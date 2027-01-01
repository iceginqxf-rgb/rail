import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildPullProjectItemsQuery,
  classifyGitHubError,
  findTaskForPullRequest,
  GITHUB_TO_STATUS,
  GitHubProjectSync,
  githubIssueNumberFromUrl,
  normalizeGitHubIssueOrPrUrl,
  parseGitHubRemote,
  parseRemoteProjectNodes,
  reconcileRemoteProjectItems,
  selectTasksNeedingPush,
  STATUS_TO_GITHUB,
  stripTaskPrefix,
  type RemoteProjectItem,
} from '../../core/server/github/github-sync.js';
import { createSshHostResolver } from '../../core/server/github/remote-url.js';
import { HandoffSubmissionSchema } from '../../core/server/schemas.js';
import { compareTasks, WorkstreamStore } from '../../core/server/storage.js';
import { WORKER_ADAPTERS, buildWorkerBrief } from '../../core/server/workers/adapters.js';
import { parseWorkerTranscript } from '../../core/server/workers/transcript.js';
import type { TaskRecord, TranscriptRound } from '../../core/server/types.js';
import { stripRawHandoffJson } from '../../ui/utils/handoff-display.js';
import { MarkdownView } from '../../ui/components/MarkdownView.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('WorkstreamStore', () => {
  it('总指挥按状态、优先级、更新时间降序查看任务，自定义列排在终态之前', () => {
    const statuses = ['in_progress', 'in_review', 'staging', 'todo', 'backlog', 'gh:P:X', 'done', 'canceled'] as const;
    const priorities = ['Urgent', 'High', 'Medium', 'Low'] as const;
    const expected = statuses.flatMap(status => priorities.flatMap(priority => ['2026-12-31', '2026-12-30'].map(updatedAt =>
      ({ status, priority, updatedAt } as TaskRecord))));
    assert.deepEqual([...expected].reverse().sort(compareTasks), expected);
  });

  it('supports task CRUD, plan.md generation, and 5-type link dedupe/removal', () => {
    const tmp = makeTempDir('ws-store-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      const t1 = store.createTask({
        title: 'Build auth module',
        notes: 'Use JWT cookies',
        priority: 'High',
        links: [{ pr_url: 'https://github.com/org/repo/pull/12' }],
      });
      assert.equal(t1.id, 'TASK-1');
      assert.equal(t1.status, 'todo');
      assert.equal(fs.existsSync(store.taskPlanPath('TASK-1')), true);

      const t2 = store.createTask({
        title: 'Add login tests',
        parentTaskId: 'TASK-1',
      });
      assert.equal(t2.id, 'TASK-2');
      assert.equal(t2.parentTaskId, 'TASK-1');

      const updated = store.updateTask('TASK-1', {
        status: 'in_review',
        stage: 'qa',
        fields: { risk: 'low', retries: 1 },
        addLinks: [
          { url: { url: 'https://example.com/spec', label: 'Spec v1' } },
          { session_id: 'wrk_abc' },
        ],
        removeLinks: [{ pr_url: 'https://github.com/org/repo/pull/12' }],
      });
      assert.equal(updated.status, 'in_review');
      assert.equal(updated.stage, 'qa');
      assert.equal(updated.fields.risk, 'low');
      assert.equal(updated.links.some((l) => 'pr_url' in l), false);
      assert.equal(updated.links.some((l) => 'session_id' in l && l.session_id === 'wrk_abc'), true);

      // Update label via remove-then-add in the same call (matches doc §3.2)
      const relabeled = store.updateTask('TASK-1', {
        removeLinks: [{ url: { url: 'https://example.com/spec' } }],
        addLinks: [{ url: { url: 'https://example.com/spec', label: 'Spec v2' } }],
      });
      const specLink = relabeled.links.find((l): l is { url: { url: string; label?: string } } => 'url' in l);
      assert.equal(specLink?.url.label, 'Spec v2');

      const ledger = store.updateLedger({
        progressEstimate: 55,
        current: 'Auth module under review',
        historyEntry: 'Opened PR #12',
      });
      assert.equal(ledger.progressEstimate, 55);
      assert.equal(ledger.history.length, 1);

      const qSet = store.queueQuestions({
        taskId: 'TASK-1',
        questions: [
          {
            header: 'Auth mode',
            question: 'Should sessions expire after 7 days?',
            context: 'Choosing session TTL affects cookie rotation policy.',
            options: ['7 days (Recommended)', '30 days'],
          },
        ],
      });
      assert.equal(qSet.status, 'pending');
      const answered = store.answerQuestionSet(qSet.id, [
        { header: 'Auth mode', question: 'Should sessions expire after 7 days?', answer: '7 days (Recommended)' },
      ]);
      assert.equal(answered.status, 'answered');

      store.initializeProject();
      const profiles = store.updateProfiles({
        defaultProfile: { provider: 'droid', model: 'claude-sonnet-4-5', reasoningEffort: 'medium' },
        autoNotifyOrchestrator: false,
      });
      assert.equal(profiles.defaultProfile.provider, 'droid');
      assert.equal(profiles.autoNotifyOrchestrator, false);

      const post = store.postThreadUpdate({ text: 'Ready to verify `TASK-1` and `TASK-2`.' });
      assert.deepEqual(post.taskIds, ['TASK-1', 'TASK-2']);

      const del = store.deleteTask('TASK-2');
      assert.equal(del.deleted, true);
      assert.equal(store.readTask('TASK-2'), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves updatedAt only for sync-metadata writes', () => {
    const tmp = makeTempDir('ws-updated-at-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      const created = store.createTask({ title: 'Sync me' });
      const past = '2020-01-01T00:00:00.000Z';
      fs.writeFileSync(store.taskJsonPath(created.id), JSON.stringify({ ...created, updatedAt: past }));

      const githubIssue = {
        owner: 'acme',
        repo: 'widgets',
        number: 7,
        url: 'https://github.com/acme/widgets/issues/7',
        lastSyncedAt: new Date().toISOString(),
      };
      const synced = store.updateTask(created.id, {
        githubIssue,
        addLinks: [{ url: { url: githubIssue.url, label: '#7' } }],
        preserveUpdatedAt: true,
      });
      assert.equal(synced.updatedAt, past);
      assert.equal(store.readTask(created.id)?.updatedAt, past);
      assert.equal(store.readTask(created.id)?.githubIssue?.number, 7);

      const edited = store.updateTask(created.id, { status: 'done' });
      assert.notEqual(edited.updatedAt, past);
      assert.equal(store.readTask(created.id)?.updatedAt, edited.updatedAt);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  function writeWorkerMetaForTest(
    store: WorkstreamStore,
    workerId: string,
    taskId: string,
    status: 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'interrupted',
    archived?: boolean
  ) {
    const meta = {
      workerId,
      taskId,
      title: `Worker ${workerId}`,
      role: 'default' as const,
      provider: 'droid' as const,
      model: 'test-model',
      reasoningEffort: 'medium' as const,
      sessionId: null,
      status,
      failureReason: null,
      pid: null,
      worktreePath: null,
      branchName: null,
      latestActivity: null,
      exitCode: null,
      handoffPath: null,
      orchestratorNotified: false,
      ...(archived !== undefined ? { archived } : {}),
      directUserTurn: false,
      nativeSubagentBrief: null,
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:00Z',
      finishedAt: null,
    };
    store.saveWorkerMeta(meta as never);
  }

  it('acknowledges only matching terminal turns without changing activity or archive preferences', () => {
    const tmp = makeTempDir('ws-ack-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      store.initializeProject('Ack test');
      for (const status of ['pending', 'running', 'waiting', 'interrupted', 'completed', 'failed'] as const) {
        writeWorkerMetaForTest(store, 'wrk_turn', 'TASK-1', status, false);
        const before = store.requireActiveWorker('wrk_turn');
        assert.deepEqual(store.ackTerminalWorker('wrk_turn', 'stale'), before);
        const expected = { ...before, orchestratorNotified: status === 'completed' || status === 'failed' };
        assert.deepEqual(store.ackTerminalWorker('wrk_turn'), expected);
        assert.deepEqual(store.ackTerminalWorker('wrk_turn'), expected);
        assert.deepEqual(store.requireActiveWorker('wrk_turn'), expected);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('archiveTerminalWorkersForTask archives terminal workers and leaves active/unrelated alone', () => {
    const tmp = makeTempDir('ws-archive-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      store.initializeProject('Archive test');
      store.createTask({ title: 'Task A' });
      store.createTask({ title: 'Task B' });

      writeWorkerMetaForTest(store, 'wrk_done', 'TASK-1', 'completed');
      writeWorkerMetaForTest(store, 'wrk_failed', 'TASK-1', 'failed');
      writeWorkerMetaForTest(store, 'wrk_int', 'TASK-1', 'interrupted');
      writeWorkerMetaForTest(store, 'wrk_run', 'TASK-1', 'running');
      writeWorkerMetaForTest(store, 'wrk_pend', 'TASK-1', 'pending');
      writeWorkerMetaForTest(store, 'wrk_other', 'TASK-2', 'completed');
      writeWorkerMetaForTest(store, 'wrk_explicit', 'TASK-1', 'completed', false);
      writeWorkerMetaForTest(store, 'wrk_already', 'TASK-1', 'completed', true);

      const count = store.archiveTerminalWorkersForTask('TASK-1');
      assert.equal(count, 3);

      const metas = new Map(store.listWorkers().map((w) => [w.workerId, w]));
      for (const id of ['wrk_done', 'wrk_failed', 'wrk_int']) {
        assert.equal(metas.get(id)?.archived, true, `${id} should be archived`);
        assert.equal(metas.get(id)?.orchestratorNotified, true, `${id} should be notified`);
      }
      for (const id of ['wrk_run', 'wrk_pend', 'wrk_other']) {
        assert.notEqual(metas.get(id)?.archived, true, `${id} should not be archived`);
      }
      assert.equal(metas.get('wrk_explicit')?.archived, false, 'explicit unarchive respected');
      assert.equal(metas.get('wrk_already')?.archived, true, 'already archived stays archived');
      assert.equal(metas.get('wrk_other')?.archived, undefined, 'other task untouched');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('HandoffSubmissionSchema', () => {
  it('rejects short whatWasImplemented and accepts valid handoff', () => {
    const bad = HandoffSubmissionSchema.safeParse({
      workerId: 'wrk_1',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: false,
      handoff: {
        whatWasImplemented: 'too short',
        whatWasLeftUndone: '',
        verification: { commandsRun: [] },
        discoveredIssues: [],
        salientSummary: 'Short summary ok',
      },
    });
    assert.equal(bad.success, false);

    const good = HandoffSubmissionSchema.safeParse({
      workerId: 'wrk_1',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented:
          'Implemented the GitHub Projects v2 status mapping helper and unit tests covering Fishbone linking.',
        whatWasLeftUndone: '',
        verification: {
          commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'All 4 test cases passed' }],
        },
        discoveredIssues: [],
        salientSummary: 'Completed mapping helper and verified with pnpm test.',
      },
    });
    assert.equal(good.success, true);
  });
});

describe('Worker CLI adapters', () => {
  const sampleParams = {
    workerId: 'wrk_test',
    taskId: 'TASK-1',
    prompt: 'Implement feature X and verify with tests.',
    model: 'test-model',
    reasoningEffort: 'high' as const,
    worktreePath: '/tmp/wt',
    sharedDir: '/tmp/shared',
    handoffSchemaPath: '/tmp/schema.json',
    lastMessagePath: '/tmp/last.txt',
    handoffOutputPath: '/tmp/handoff.json',
  };

  it('builds start and resume commands for codex, droid, pi, claude', () => {
    const codexStart = WORKER_ADAPTERS.codex.buildStartCommand(sampleParams);
    assert.ok(codexStart.args.includes('exec'));
    assert.ok(codexStart.args.includes('--output-schema'));
    assert.ok(codexStart.args.includes('model_reasoning_effort=high'));

    const codexResume = WORKER_ADAPTERS.codex.buildResumeCommand(sampleParams, 'sess_1', 'Fix lint');
    assert.ok(codexResume.args.includes('resume'));
    assert.ok(codexResume.args.includes('sess_1'));

    const droidStart = WORKER_ADAPTERS.droid.buildStartCommand(sampleParams);
    assert.ok(droidStart.args.includes('stream-json'));
    assert.ok(droidStart.args.includes('-m'));
    assert.ok(droidStart.args.includes('-r'));
    assert.ok(droidStart.args.includes('--trust-folder'));

    const droidToolEvt = WORKER_ADAPTERS.droid.parseEventLine(
      JSON.stringify({ type: 'tool_call', toolName: 'Execute', session_id: 'sess_d1' })
    );
    assert.equal(droidToolEvt.sessionId, 'sess_d1');
    assert.equal(droidToolEvt.activity, 'tool: Execute');

    const droidDoneEvt = WORKER_ADAPTERS.droid.parseEventLine(
      JSON.stringify({ type: 'completion', session_id: 'sess_d1', finalText: '{"whatWasImplemented":"x"}' })
    );
    assert.equal(droidDoneEvt.sessionId, 'sess_d1');
    assert.ok(droidDoneEvt.candidateHandoffJson);

    const piStart = WORKER_ADAPTERS.pi.buildStartCommand(sampleParams);
    assert.ok(piStart.args.includes('--thinking'));
    assert.ok(piStart.args.includes('--model'));

    const claudeResume = WORKER_ADAPTERS.claude.buildResumeCommand(sampleParams, 'cs_9', 'Add test');
    assert.ok(claudeResume.args.includes('--resume'));
    assert.ok(claudeResume.args.includes('cs_9'));
  });
});

describe('GitHub Project helpers', () => {
  it('maps statuses bidirectionally between Workstream and GitHub Projects v2', () => {
    assert.equal(STATUS_TO_GITHUB.in_progress, 'In Progress');
    assert.equal(STATUS_TO_GITHUB.in_review, 'In Review');
    assert.equal(GITHUB_TO_STATUS.get('in review'), 'in_review');
    assert.equal(GITHUB_TO_STATUS.get('in progress'), 'in_progress');
    assert.equal(GITHUB_TO_STATUS.get('done'), 'done');
    assert.equal(GITHUB_TO_STATUS.get('backlog'), 'backlog');

    // Round-trip every status.
    for (const [status, option] of Object.entries(STATUS_TO_GITHUB)) {
      assert.equal(GITHUB_TO_STATUS.get(option.toLowerCase()), status);
    }
  });

  it('matches the complete GitHub host and removes just one trailing .git', () => {
    assert.deepEqual(parseGitHubRemote('https://github.com/iceginqxf-rgb/harness-workstream.git'), {
      owner: 'iceginqxf-rgb',
      repo: 'harness-workstream',
    });
    assert.deepEqual(parseGitHubRemote('git@github.com:iceginqxf-rgb/rail.git'), {
      owner: 'iceginqxf-rgb',
      repo: 'rail',
    });
    for (const url of [
      ' github.com:Org/my.git.repo.git\n',
      'ssh://git@SSH.GITHUB.COM:443/Org/my.git.repo.git',
      'ssh://github.com:22/Org/my.git.repo',
      'https://user@GitHub.com/Org/my.git.repo.git/',
    ]) {
      assert.deepEqual(parseGitHubRemote(url), { owner: 'Org', repo: 'my.git.repo' }, url);
    }
    assert.deepEqual(parseGitHubRemote('git@github.com:Org/r.git.git'), { owner: 'Org', repo: 'r.git' });
    for (const url of [
      'https://example.com/github.com/o/r.git',
      'https://github.com@example.com/o/r.git',
      'https://notgithub.com/o/r.git',
      'git@github.com.example:o/r.git',
      'git@gitlab.com:o/r.git',
      'ssh://git@github.com:bad/o/r.git',
      'ssh://git@github.com:65536/o/r.git',
      'ssh://github.com/o/extra/r.git',
      'https://github.com/other/../o/r',
      'https://github.com/o/.git',
      'https://github.com/o/..',
      'https://github.com/o',
      'git://github.com/o/r',
    ]) {
      assert.equal(parseGitHubRemote(url, () => null), null, url);
    }
  });

  it('reads simple SSH aliases lazily, once per scan, and never for HTTPS', () => {
    let reads = 0;
    const resolveHost = createSshHostResolver(() => {
      reads++;
      return `
        # work account
        Host GitHub-Work
          User git
          HostName = GITHUB.COM  # direct
          IdentityFile ~/.ssh/work
        Host tunnel
          HostName ssh.github.com
        Host *
          ServerAliveInterval 60
      `;
    });
    const expected = { owner: 'o', repo: 'r' };
    assert.equal(parseGitHubRemote('https://github-work/o/r', resolveHost), null);
    assert.deepEqual(parseGitHubRemote('git@github.com:o/r', resolveHost), expected);
    assert.equal(reads, 0);
    assert.deepEqual(parseGitHubRemote('git@github-work:o/r', resolveHost), expected);
    assert.deepEqual(parseGitHubRemote('ssh://git@tunnel:443/o/r.git', resolveHost), expected);
    assert.equal(parseGitHubRemote('git@github-other:o/r', resolveHost), null);
    assert.equal(reads, 1);
  });

  it('rejects ambiguous, indirect, missing and non-GitHub SSH mappings', () => {
    const remote = 'git@work:o/r.git';
    const exact = 'Host work\n  HostName github.com';
    for (const config of [
      '',
      'Host work\n  HostName gitlab.com',
      'Host work\n  HostName github.com.example',
      'Host work\n  HostName other\nHost other\n  HostName github.com',
      'Host w*\n  HostName github.com',
      'Host work other\n  HostName github.com',
      exact + '\n  HostName example.com',
      exact + '\nHost WORK\n  HostName ssh.github.com',
      'Host *\n  HostName other.com\n' + exact,
      'Include extra.conf\n' + exact,
      'Match exec "false"\n  HostName example.com\n' + exact,
    ]) {
      assert.equal(parseGitHubRemote(remote, createSshHostResolver(() => config)), null, config);
    }
    const missing = createSshHostResolver(() => { throw new Error('ENOENT'); });
    assert.equal(parseGitHubRemote(remote, missing), null);
  });

  it('classifies raw gh errors into network/auth/not_found/unknown', () => {
    const network = classifyGitHubError(new Error('read ECONNRESET'));
    assert.equal(network.code, 'network');
    assert.match(network.message, /unreachable|retry/i);

    const eof = classifyGitHubError({ stderr: 'unexpected EOF' });
    assert.equal(eof.code, 'network');

    const auth = classifyGitHubError(new Error('HTTP 403: Resource not accessible by integration'));
    assert.equal(auth.code, 'auth');
    assert.match(auth.message, /authentication|scope/i);

    const notFound = classifyGitHubError(new Error('HTTP 404: Not Found'));
    assert.equal(notFound.code, 'not_found');
    assert.match(notFound.message, /not found/i);

    const unknown = classifyGitHubError(new Error('something weird happened'));
    assert.equal(unknown.code, 'unknown');
    assert.match(unknown.message, /sync failed/i);
  });
});

describe('reconcileRemoteProjectItems', () => {
  const ctx = { owner: 'acme', repo: 'widgets' };

  function makeTask(overrides: Partial<import('../../core/server/types.js').TaskRecord> = {}) {
    return {
      id: 'TASK-1',
      taskSource: 'github_project' as const,
      title: 'Local title',
      notes: 'local notes',
      status: 'todo' as const,
      stage: null,
      priority: 'Medium' as const,
      parentTaskId: null,
      fields: {},
      links: [
        { document: { path: '.workstream/tasks/TASK-1/plan.md', label: 'plan.md' } },
        { session_id: 'sess-1' },
        { pr_url: 'https://github.com/acme/widgets/pull/7' },
      ],
      githubIssue: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...overrides,
    };
  }

  it('maps P0 through P3 on both host import and subsequent updates', () => {
    const priorities = ['Urgent', 'High', 'Medium', 'Low'] as const;
    for (const [index, priority] of priorities.entries()) {
      const issue = { ...ctx, number: 42, url: 'https://github.com/acme/widgets/issues/42' };
      const remote = [{ ...issue, itemId: 'ITEM', repo: 'acme/widgets', title: 'Remote',
        statusName: 'Todo', priorityName: 'P' + index }];
      assert.equal(reconcileRemoteProjectItems([], remote, ctx).creates[0].priority, priority);
      const task = makeTask({ githubIssue: issue, priority: priorities[(index + 1) % 4] });
      assert.equal(reconcileRemoteProjectItems([task], remote, ctx).updates[0].patch.priority, priority);
    }
  });

  it('imports a brand-new remote issue as a create entry', () => {
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_1',
        issueNodeId: 'I_1',
        number: 42,
        title: 'Remote-only task',
        body: 'Created in GitHub',
        url: 'https://github.com/acme/widgets/issues/42',
        repo: 'acme/widgets',
        statusName: 'In Progress',
        priorityName: 'High',
      },
    ];
    const res = reconcileRemoteProjectItems([], remote, ctx);
    assert.equal(res.updates.length, 0);
    assert.equal(res.creates.length, 1);
    assert.equal(res.creates[0].title, 'Remote-only task');
    assert.equal(res.creates[0].status, 'in_progress');
    assert.equal(res.creates[0].priority, 'High');
    assert.equal(res.creates[0].githubIssue.number, 42);
    assert.equal(res.creates[0].githubIssue.projectItemId, 'PVTI_1');
  });

  it('updates matched task status/priority while preserving local links', () => {
    const local = makeTask({
      id: 'TASK-9',
      title: 'Already synced',
      status: 'todo',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 55,
        url: 'https://github.com/acme/widgets/issues/55',
      },
    });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_9',
        issueNodeId: 'I_9',
        number: 55,
        title: 'Already synced',
        repo: 'acme/widgets',
        statusName: 'Done',
        priorityName: 'Urgent',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.creates.length, 0);
    assert.equal(res.updates.length, 1);
    const patch = res.updates[0].patch;
    assert.equal(patch.status, 'done');
    assert.equal(patch.priority, 'Urgent');
    // Local links must not appear in the patch (they are preserved by updateTask).
    assert.equal('links' in patch, false);
    assert.equal('notes' in patch, false);
  });

  it('strips [TASK-N] prefix and matches by task id when issue link missing', () => {
    const local = makeTask({ id: 'TASK-3', title: 'Clean title', githubIssue: null });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_3',
        issueNodeId: 'I_3',
        number: 77,
        title: '[TASK-3] Clean title',
        repo: 'acme/widgets',
        statusName: 'In Review',
        url: 'https://github.com/acme/widgets/issues/77',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.updates.length, 1);
    assert.equal(res.updates[0].taskId, 'TASK-3');
    assert.equal(res.updates[0].patch.status, 'in_review');
    assert.equal(res.updates[0].patch.githubIssue?.number, 77);
    assert.equal(res.creates.length, 0);
    assert.equal(stripTaskPrefix('[TASK-3] Clean title'), 'Clean title');
  });

  it('does not create duplicates for items already claimed by issue number', () => {
    const local = makeTask({
      id: 'TASK-5',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 99,
        url: 'https://github.com/acme/widgets/issues/99',
      },
    });
    const remote: RemoteProjectItem[] = [
      {
        itemId: 'PVTI_5',
        issueNodeId: 'I_5',
        number: 99,
        title: 'Synced issue',
        repo: 'acme/widgets',
        statusName: 'Todo',
      },
    ];
    const res = reconcileRemoteProjectItems([local], remote, ctx);
    assert.equal(res.creates.length, 0);
    // No status/priority change, but projectItemId is refreshed on the link.
    assert.equal(res.updates.length, 1);
    assert.equal(res.updates[0].patch.githubIssue?.projectItemId, 'PVTI_5');
    assert.equal(res.updates[0].patch.status, undefined);
    assert.equal(res.updates[0].patch.priority, undefined);
  });
});

describe('selectTasksNeedingPush', () => {
  const ctx = { owner: 'acme', repo: 'widgets' };

  function makeTask(overrides: Partial<import('../../core/server/types.js').TaskRecord> = {}) {
    return {
      id: 'TASK-1',
      taskSource: 'github_project' as const,
      title: 'Local title',
      notes: '',
      status: 'todo' as const,
      stage: null,
      priority: 'Medium' as const,
      parentTaskId: null,
      fields: {},
      links: [],
      githubIssue: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...overrides,
    };
  }

  function remoteItem(overrides: Partial<RemoteProjectItem> = {}): RemoteProjectItem {
    return {
      itemId: 'PVTI_1',
      issueNodeId: 'I_1',
      number: 10,
      title: 'Task',
      repo: 'acme/widgets',
      statusName: 'Todo',
      url: 'https://github.com/acme/widgets/issues/10',
      ...overrides,
    };
  }

  it('includes an unlinked task (needs create + link)', () => {
    const task = makeTask({ id: 'TASK-1', githubIssue: null });
    const res = selectTasksNeedingPush([task], [], ctx);
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'TASK-1');
  });

  it('skips an unchanged remote task (status matches, ids present)', () => {
    const task = makeTask({
      id: 'TASK-2',
      status: 'in_progress',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 20,
        url: 'https://github.com/acme/widgets/issues/20',
        nodeId: 'I_20',
        projectItemId: 'PVTI_20',
      },
    });
    const remote = [
      remoteItem({
        itemId: 'PVTI_20',
        issueNodeId: 'I_20',
        number: 20,
        statusName: 'In Progress',
      }),
    ];
    const res = selectTasksNeedingPush([task], remote, ctx);
    assert.equal(res.length, 0);
  });

  it('includes an explicit local status change when the remote status differs', () => {
    const task = makeTask({
      githubStatusPending: true,
      id: 'TASK-3',
      status: 'todo',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 30,
        url: 'https://github.com/acme/widgets/issues/30',
        nodeId: 'I_30',
        projectItemId: 'PVTI_30',
      },
    });
    const remote = [
      remoteItem({
        itemId: 'PVTI_30',
        issueNodeId: 'I_30',
        number: 30,
        statusName: 'Done',
      }),
    ];
    const res = selectTasksNeedingPush([task], remote, ctx);
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'TASK-3');
  });

  it('includes a task whose remote item is missing from the board', () => {
    const task = makeTask({
      id: 'TASK-4',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 40,
        url: 'https://github.com/acme/widgets/issues/40',
        nodeId: 'I_40',
        projectItemId: 'PVTI_40',
      },
    });
    const res = selectTasksNeedingPush([task], [], ctx);
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'TASK-4');
  });

  it('does not write status to repair a missing projectItemId or nodeId', () => {
    const task = makeTask({
      id: 'TASK-5',
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 50,
        url: 'https://github.com/acme/widgets/issues/50',
        // nodeId / projectItemId intentionally absent
      },
    });
    const remote = [
      remoteItem({
        itemId: 'PVTI_50',
        issueNodeId: 'I_50',
        number: 50,
        statusName: 'Todo',
      }),
    ];
    const res = selectTasksNeedingPush([task], remote, ctx);
    assert.deepEqual(res, []);
  });
});

describe('GitHub Project pull query & parser', () => {
  const singleSelect = (field: string, name: string) => ({ name, field: { name: field } });
  const node = (itemId: string, content: Record<string, unknown>, status = 'In Progress') => ({
    id: itemId,
    fieldValues: { nodes: [{}, singleSelect('Status', status), singleSelect('Priority', 'High')] },
    content,
  });
  const issueContent = {
    __typename: 'Issue',
    id: 'I_1',
    number: 10,
    title: '[TASK-1] Local title',
    body: 'Body',
    url: 'https://github.com/acme/widgets/issues/10',
    state: 'OPEN',
    repository: { nameWithOwner: 'acme/widgets' },
  };

  it('selects content.__typename for both root types', () => {
    for (const rootType of ['user', 'organization'] as const) {
      const query = buildPullProjectItemsQuery(rootType);
      assert.ok(query.includes(`${rootType}(login: $owner)`));
      assert.match(query, /content \{\s*__typename\s/);
    }
  });

  it('parses Issue, PullRequest and DraftIssue nodes and skips nodes without a known __typename', () => {
    const { __typename: _omitted, ...untyped } = issueContent;
    const items = parseRemoteProjectNodes([
      node('PVTI_1', issueContent),
      node('PVTI_2', {
        ...issueContent,
        __typename: 'PullRequest',
        id: 'PR_2',
        number: 11,
        url: 'https://github.com/acme/widgets/pull/11',
        state: 'MERGED',
      }),
      node('PVTI_3', { __typename: 'DraftIssue', id: 'DI_3', title: 'Draft', body: 'Idea' }),
      node('PVTI_4', untyped),
      node('PVTI_5', { ...issueContent, __typename: 'Unknown' }),
      { id: 'PVTI_6', content: null },
    ]);

    assert.deepEqual(
      items.map((i) => i.itemId),
      ['PVTI_1', 'PVTI_2', 'PVTI_3']
    );
    assert.deepEqual(items[0], {
      itemId: 'PVTI_1',
      issueNodeId: 'I_1',
      number: 10,
      title: '[TASK-1] Local title',
      body: 'Body',
      url: 'https://github.com/acme/widgets/issues/10',
      state: 'OPEN',
      repo: 'acme/widgets',
      statusName: 'In Progress',
      priorityName: 'High',
    });
    assert.equal(items[1].issueNodeId, 'PR_2');
    assert.equal(items[1].number, 11);
    assert.equal(items[1].state, 'MERGED');
    assert.equal(items[2].issueNodeId, undefined);
    assert.equal(items[2].number, undefined);
    assert.equal(items[2].title, 'Draft');
    assert.equal(items[2].body, 'Idea');
  });

  it('leaves an already-synced task out of the push set after parsing', () => {
    const task: import('../../core/server/types.js').TaskRecord = {
      id: 'TASK-1',
      taskSource: 'github_project' as const,
      title: 'Local title',
      notes: '',
      status: 'in_progress',
      stage: null,
      priority: 'High',
      parentTaskId: null,
      fields: {},
      links: [],
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 10,
        url: 'https://github.com/acme/widgets/issues/10',
        nodeId: 'I_1',
        projectItemId: 'PVTI_1',
      },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const remote = parseRemoteProjectNodes([node('PVTI_1', issueContent)]);
    assert.deepEqual(selectTasksNeedingPush([task], remote, { owner: 'acme', repo: 'widgets' }), []);
  });
});

describe('GitHub Project sync with a working pull', () => {
  const past = '2020-01-01T00:00:00.000Z';
  const later = '2021-01-01T00:00:00.000Z';

  const boardItem = (number: number, statusName: string, taskId = 'TASK-1'): RemoteProjectItem => ({
    itemId: `PVTI_${number}`,
    issueNodeId: `I_${number}`,
    number,
    title: `[${taskId}] Title`,
    repo: 'acme/widgets',
    url: `https://github.com/acme/widgets/issues/${number}`,
    statusName,
  });

  async function runSync(
    local: { status: 'todo' | 'done'; updatedAt: string; lastSyncedAt: string },
    board: RemoteProjectItem[]
  ) {
    const tmp = makeTempDir('ws-sync-');
    try {
      const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') });
      store.saveState({
        githubProject: {
          ...store.getState().githubProject,
          enabled: true,
          owner: 'acme',
          repo: 'widgets',
          projectNumber: 1,
          projectId: 'PVT_1',
        },
      });
      const created = store.createTask({ title: 'Title', status: local.status });
      fs.writeFileSync(
        store.taskJsonPath(created.id),
        JSON.stringify({
          ...created,
          githubStatusPending: undefined, // pre-migration fixture
          updatedAt: local.updatedAt,
          githubIssue: {
            owner: 'acme',
            repo: 'widgets',
            number: 10,
            url: 'https://github.com/acme/widgets/issues/10',
            nodeId: 'I_10',
            projectItemId: 'PVTI_10',
            lastSyncedAt: local.lastSyncedAt,
          },
        })
      );
      const sync = new GitHubProjectSync(store);
      const pushed: string[] = [];
      sync.pullFromProject = async () => board;
      (sync as unknown as { pushTask: typeof sync.syncTask }).pushTask = async (task) => {
        pushed.push(task.status);
        return task;
      };
      await sync.syncAllTasks();
      return { task: store.readTask('TASK-10')!, pushed };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it('leaves an unchanged task in place', async () => {
    const { task, pushed } = await runSync(
      { status: 'todo', updatedAt: past, lastSyncedAt: later },
      [boardItem(10, 'Todo')]
    );
    assert.equal(task.updatedAt, past);
    assert.deepEqual(pushed, []);
  });

  it('applies a board status change to a task with nothing unpushed', async () => {
    const { task, pushed } = await runSync(
      { status: 'todo', updatedAt: past, lastSyncedAt: later },
      [boardItem(10, 'Done')]
    );
    assert.equal(task.status, 'done');
    assert.notEqual(task.updatedAt, past);
    assert.ok(task.githubIssue!.lastSyncedAt! >= task.updatedAt);
    assert.deepEqual(pushed, []);
  });

  it('pushes, rather than reverts, a local status change newer than the last sync', async () => {
    const { task, pushed } = await runSync(
      { status: 'done', updatedAt: later, lastSyncedAt: past },
      [boardItem(10, 'Todo')]
    );
    assert.equal(task.status, 'done');
    assert.equal(task.updatedAt, later);
    assert.equal(task.githubIssue!.lastSyncedAt, past);
    assert.deepEqual(pushed, ['done']);
  });

  it('stamps a task that already matches the board without reordering it', async () => {
    const { task } = await runSync(
      { status: 'todo', updatedAt: later, lastSyncedAt: past },
      [boardItem(10, 'Todo')]
    );
    assert.equal(task.updatedAt, later);
    assert.ok(task.githubIssue!.lastSyncedAt! > later);
  });

  it('ignores a duplicate [TASK-N] issue when the linked issue is on the board', async () => {
    const { task, pushed } = await runSync(
      { status: 'done', updatedAt: past, lastSyncedAt: later },
      [boardItem(9, 'In Progress'), boardItem(10, 'Done')]
    );
    assert.equal(task.status, 'done');
    assert.equal(task.updatedAt, past);
    assert.deepEqual(pushed, []);
  });
});

describe('findTaskForPullRequest', () => {
  const pr = {
    url: 'https://github.com/acme/widgets/pull/42',
    number: 42,
    repo: 'acme/widgets',
  };

  function task(overrides: Record<string, unknown> = {}) {
    return {
      id: 'TASK-1',
      taskSource: 'github_project' as const,
      title: 'Task',
      notes: '',
      status: 'in_review' as const,
      stage: null,
      priority: 'Medium' as const,
      parentTaskId: null,
      fields: {},
      links: [],
      githubIssue: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...overrides,
    } as import('../../core/server/types.js').TaskRecord;
  }

  it('normalizes GitHub issue/PR URLs and extracts issue numbers', () => {
    assert.equal(
      normalizeGitHubIssueOrPrUrl('https://github.com/acme/widgets/pull/42'),
      'https://github.com/acme/widgets/pull/42'
    );
    assert.equal(
      normalizeGitHubIssueOrPrUrl('https://github.com/acme/widgets/issues/7/'),
      'https://github.com/acme/widgets/issues/7'
    );
    assert.equal(
      normalizeGitHubIssueOrPrUrl('https://github.com/acme/widgets/pull/042'),
      'https://github.com/acme/widgets/pull/42'
    );
    assert.equal(githubIssueNumberFromUrl('https://github.com/acme/widgets/pull/42'), 42);
    assert.equal(githubIssueNumberFromUrl('not a url'), null);
  });

  it('matches by exact normalized pr_url link', () => {
    const t = task({ links: [{ pr_url: 'https://github.com/acme/widgets/pull/42' }] });
    assert.equal(findTaskForPullRequest([t], pr)?.id, 'TASK-1');
  });

  it('matches by githubIssue owner/repo/number', () => {
    const t = task({
      githubIssue: {
        owner: 'acme',
        repo: 'widgets',
        number: 42,
        url: 'https://github.com/acme/widgets/issues/42',
      },
    });
    assert.equal(findTaskForPullRequest([t], pr)?.id, 'TASK-1');
  });

  it('matches by url link containing pull number in same repo', () => {
    const t = task({ links: [{ url: { url: 'https://github.com/acme/widgets/pull/42', label: 'PR' } }] });
    assert.equal(findTaskForPullRequest([t], pr)?.id, 'TASK-1');
  });

  it('matches by closing keyword mention in notes', () => {
    const t = task({ notes: 'Closes #42 once merged' });
    assert.equal(findTaskForPullRequest([t], pr)?.id, 'TASK-1');
  });

  it('does not match a different repo or number', () => {
    const otherRepo = task({ links: [{ pr_url: 'https://github.com/acme/other/pull/42' }] });
    const otherNum = task({ links: [{ pr_url: 'https://github.com/acme/widgets/pull/99' }] });
    assert.equal(findTaskForPullRequest([otherRepo, otherNum], pr), null);
  });
});

describe('Lifecycle hooks', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');

  it('fails open for inactive conversations and blocks orchestrator edits when active', () => {
    const tmp = makeTempDir('ws-hook-');
    try {
      const inactiveOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-other',
          workspacePaths: [tmp],
          toolCall: { name: 'edit_file', args: { Path: path.join(tmp, 'src/a.ts') } },
        }),
        encoding: 'utf8',
      });
      assert.equal(inactiveOut.trim(), '{}');

      // Activate workstream
      fs.mkdirSync(path.join(tmp, '.workstream'), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, '.workstream/state.json'),
        JSON.stringify({ active: true, orchestratorConversationId: 'conv-orch' }),
        'utf8'
      );

      const deniedOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          toolCall: { name: 'edit_file', args: { Path: path.join(tmp, 'src/a.ts') } },
        }),
        encoding: 'utf8',
      });
      const denied = JSON.parse(deniedOut) as { decision?: string };
      assert.equal(denied.decision, 'deny');

      const allowedPlanOut = execFileSync('node', [path.join(repoRoot, 'hooks/pre-tool-use.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          toolCall: { name: 'write_file', args: { Path: path.join(tmp, '.workstream/tasks/TASK-1/plan.md') } },
        }),
        encoding: 'utf8',
      });
      assert.equal(allowedPlanOut.trim(), '{}');

      const stopIdleOut = execFileSync('node', [path.join(repoRoot, 'hooks/stop-check.mjs')], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [tmp],
          continuationActive: false,
        }),
        encoding: 'utf8',
      });
      assert.equal(stopIdleOut.trim(), '{}');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  function activateWorkstream(tmp: string, conversationId: string) {
    fs.mkdirSync(path.join(tmp, '.workstream'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, '.workstream/state.json'),
      JSON.stringify({ active: true, orchestratorConversationId: conversationId }),
      'utf8'
    );
  }

  function writeWorkerMeta(
    tmp: string,
    workerId: string,
    status: 'running' | 'completed' | 'failed',
    orchestratorNotified = false
  ) {
    const runDir = path.join(tmp, '.workstream', 'runs', workerId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'meta.json'),
      JSON.stringify({
        workerId,
        taskId: 'TASK-1',
        title: `Worker ${workerId}`,
        status,
        failureReason: status === 'failed' ? 'boom' : null,
        orchestratorNotified,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      }),
      'utf8'
    );
  }

  function runHook(script: string, payload: object, env = process.env) {
    const out = execFileSync(process.execPath, [path.join(repoRoot, 'hooks', script)], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env,
    });
    return JSON.parse(out) as { decision?: string; reason?: string };
  }

  function runStopCheck(tmp: string, conversationId: string) {
    return runHook('stop-check.mjs', { conversationId, workspacePaths: [tmp], continuationActive: false });
  }

  it('stop-check calls a task on a board by its Issue', (t) => {
    const tmp = makeTempDir('ws-stop-issue-');
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    activateWorkstream(tmp, 'conv-orch');
    writeWorkerMeta(tmp, 'wrk_a', 'completed');
    const file = path.join(tmp, '.workstream/state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...state, taskSource: 'github_project', githubProject: { enabled: true, owner: 'org', repo: 'r' } }));
    fs.mkdirSync(path.join(tmp, '.workstream/tasks/TASK-1'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.workstream/tasks/TASK-1/task.json'), JSON.stringify({ id: 'TASK-1', githubIssue: { owner: 'org', repo: 'r', number: 188 } }));
    assert.match(runStopCheck(tmp, 'conv-orch').reason ?? '', /wrk_a \(TASK-188: completed\)/);
  });

  for (const continuationActive of [false, true, undefined, null, 0]) {
    it(`stop-check handles continuationActive=${continuationActive} with pending work`, (t) => {
      const tmp = makeTempDir('ws-stop-flag-');
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      activateWorkstream(tmp, 'conv-orch');
      writeWorkerMeta(tmp, 'wrk_a', 'completed');
      const result = runHook('stop-check.mjs', {
        conversationId: 'conv-orch', workspacePaths: [tmp], continuationActive,
      });
      if (continuationActive === false) assert.equal(result.decision, 'continue');
      else assert.deepEqual(result, {});
    });
  }

  for (const source of ['WORKSTREAM_DATA_DIR', 'PLUGIN_DATA', 'default'] as const) {
    it(`resolves the same data directory from ${source} for all three hooks`, (t) => {
      const tmp = makeTempDir('ws-hook-data-');
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const override = path.join(tmp, 'override');
      const plugin = path.join(tmp, 'plugin');
      const fallback = path.join(tmp, '.gemini', 'config', 'plugin-data', 'harness-workstream');
      const env = {
        ...process.env,
        HOME: tmp,
        WORKSTREAM_DATA_DIR: source === 'WORKSTREAM_DATA_DIR' ? override : '',
        PLUGIN_DATA: source === 'default' ? '' : plugin,
      };
      const dataDir = { WORKSTREAM_DATA_DIR: override, PLUGIN_DATA: plugin, default: fallback }[source];
      const conversationId = 'conv-orch';
      const project = path.join(tmp, 'project');
      activateWorkstream(project, conversationId);
      writeWorkerMeta(project, 'wrk_a', 'completed');
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'active-orchestrators.json'),
        JSON.stringify({ [conversationId]: path.join(project, '.workstream') }));

      // No state under the supplied root, so only the selected registry can activate these hooks.
      const workspace = path.join(tmp, 'workspace');
      fs.mkdirSync(workspace);
      const input = { conversationId, workspacePaths: [workspace] };
      assert.equal(runHook('pre-tool-use.mjs', {
        ...input, toolCall: { name: 'edit_file', args: { Path: path.join(workspace, 'source.ts') } },
      }, env).decision, 'deny');
      assert.equal(runHook('stop-check.mjs', { ...input, continuationActive: false }, env).decision, 'continue');
      assert.deepEqual(runHook('track-workspace.mjs', { ...input, hookEventName: 'PreInvocation' }, env), {});
      const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
      assert.equal(context.workspaceRoot, workspace);
      assert.equal(context.conversationId, conversationId);
      for (const dir of [override, plugin, fallback]) {
        if (dir !== dataDir) assert.equal(fs.existsSync(path.join(dir, 'active-context.json')), false);
      }
    });
  }

  it('stop-check allows Stop quietly when a completed worker is still being acked by running siblings', () => {
    const tmp = makeTempDir('ws-stop-wave-');
    try {
      activateWorkstream(tmp, 'conv-orch');
      writeWorkerMeta(tmp, 'wrk_a', 'completed');
      writeWorkerMeta(tmp, 'wrk_b', 'running');
      const result = runStopCheck(tmp, 'conv-orch');
      assert.equal(result.decision, undefined);
      assert.equal(Object.keys(result).length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('stop-check continues fail-fast when an unacked worker failed even while siblings run', () => {
    const tmp = makeTempDir('ws-stop-fail-');
    try {
      activateWorkstream(tmp, 'conv-orch');
      writeWorkerMeta(tmp, 'wrk_a', 'failed');
      writeWorkerMeta(tmp, 'wrk_b', 'running');
      const result = runStopCheck(tmp, 'conv-orch');
      assert.equal(result.decision, 'continue');
      assert.ok(result.reason?.includes('wrk_a'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('stop-check continues for unacked completed workers once no workers remain running', () => {
    const tmp = makeTempDir('ws-stop-done-');
    try {
      activateWorkstream(tmp, 'conv-orch');
      writeWorkerMeta(tmp, 'wrk_a', 'completed');
      const result = runStopCheck(tmp, 'conv-orch');
      assert.equal(result.decision, 'continue');
      assert.ok(result.reason?.includes('wrk_a'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

const actionsOf = (round: TranscriptRound) =>
  round.segments.flatMap((s) =>
    s.kind === 'activity' ? s.steps.flatMap((step) => (step.kind === 'action' ? [step.action] : [])) : []
  );
const textsOf = (round: TranscriptRound, kind: 'commentary' | 'conclusion') =>
  round.segments.flatMap((s) => (s.kind === kind ? [s.text] : []));

describe('Worker transcript parser', () => {
  it('groups tool actions, extracts produced files, metrics, and user follow-ups', () => {
    const tmp = makeTempDir('ws-tr-');
    // The worktree root must live outside os.tmpdir() — recordProducedFile
    // intentionally drops files inside temp dirs as non-deliverables.
    const worktree = path.join(path.sep, 'srv', 'agy-ws', 'worktree-wrk_tr');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T05:00:00Z',
          raw: JSON.stringify({ type: 'message', role: 'user', text: 'Initial brief' }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:01Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Now let me look at the codebase...',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:02Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c1',
            toolName: 'Create',
            parameters: { file_path: path.join(worktree, 'scripts/doctor.mjs') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:03Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c2',
            toolName: 'Edit',
            parameters: { file_path: path.join(worktree, 'README.md') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:04Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c3',
            toolName: 'Execute',
            parameters: { command: 'node scripts/doctor.mjs' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:05Z',
          raw: JSON.stringify({ type: 'tool_result', id: 'c3', isError: false, value: 'PASS' }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:00:06Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Done! Created `scripts/doctor.mjs`.',
            numTurns: 4,
            durationMs: 12000,
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:00Z',
          type: 'user_followup',
          text: 'Please also add --json flag.',
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:01Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Let me add the flag now.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:02Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'c4',
            toolName: 'Edit',
            parameters: { file_path: path.join(worktree, 'scripts/doctor.mjs') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T05:01:03Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Added --json flag support.',
            numTurns: 2,
            durationMs: 5000,
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_demo', eventsFile, worktree, worktree);
      assert.equal(tr.entries.length, 8);
      assert.equal(tr.entries[0].type, 'orchestrator_brief');
      assert.equal(tr.entries[1].type, 'assistant_message'); // intermediate note
      assert.equal(tr.entries[2].type, 'action_group');
      if (tr.entries[2].type === 'action_group') {
        assert.equal(tr.entries[2].counts.created, 1);
        assert.equal(tr.entries[2].counts.edited, 1);
        assert.equal(tr.entries[2].counts.commands, 1);
        assert.ok(tr.entries[2].summary.includes('Created 1 file'));
      }
      assert.equal(tr.entries[3].type, 'assistant_message'); // final receipt round 1
      assert.equal(tr.entries[4].type, 'user_followup');
      assert.equal(tr.entries[5].type, 'assistant_message'); // intermediate note round 2
      assert.equal(tr.entries[6].type, 'action_group'); // round 2 actions
      assert.equal(tr.entries[7].type, 'assistant_message'); // final receipt round 2
      assert.equal(tr.producedFiles.length, 2);
      assert.equal(tr.metrics.durationMs, 5000);
      assert.equal(tr.metrics.numTurns, 2);

      // === Round grouping assertions ===
      assert.equal(tr.rounds.length, 2);

      // Round 1: orchestrator brief
      const r1 = tr.rounds[0];
      assert.equal(r1.index, 1);
      assert.equal(r1.prompt.kind, 'orchestrator');
      assert.equal(r1.prompt.text, 'Initial brief');
      assert.deepEqual(actionsOf(r1).map((a) => a.kind), ['create', 'edit', 'command']);
      assert.deepEqual(textsOf(r1, 'commentary'), ['Now let me look at the codebase...']);
      assert.equal(r1.durationMs, 12000);
      assert.equal(r1.status, 'completed');
      assert.deepEqual(textsOf(r1, 'conclusion'), ['Done! Created `scripts/doctor.mjs`.']);
      assert.equal(r1.producedFiles.length, 2);

      // Round 2: user follow-up
      const r2 = tr.rounds[1];
      assert.equal(r2.index, 2);
      assert.equal(r2.prompt.kind, 'user');
      assert.equal(r2.prompt.text, 'Please also add --json flag.');
      assert.deepEqual(actionsOf(r2).map((a) => a.kind), ['edit']);
      assert.deepEqual(textsOf(r2, 'commentary'), ['Let me add the flag now.']);
      assert.equal(r2.durationMs, 5000);
      assert.deepEqual(textsOf(r2, 'conclusion'), ['Added --json flag support.']);
      // doctor.mjs was edited in round 2, so it should appear in round 2's producedFiles
      assert.ok(r2.producedFiles.some((f) => f.name === 'doctor.mjs'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('recovers Round 1 from a truncated >4KB user JSON line (wrk_97d73b64 failure mode)', () => {
    const tmp = makeTempDir('ws-tr-trunc-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      // Build a giant user message that exceeds the old 4000-char slice, then
      // truncate the JSON mid-string exactly like the old runner did.
      const giantBrief = 'A'.repeat(6000) + 'TAIL_MARKER';
      const fullUserJson = JSON.stringify({ type: 'message', role: 'user', text: giantBrief });
      const truncatedRaw = fullUserJson.slice(0, 4000);

      const lines = [
        JSON.stringify({
          ts: '2026-12-25T06:00:00Z',
          stream: 'stdout',
          raw: truncatedRaw,
        }),
        JSON.stringify({
          ts: '2026-12-25T06:00:01Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 't1',
            toolName: 'Execute',
            parameters: { command: 'pnpm test' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T06:00:02Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 't2',
            toolName: 'Edit',
            parameters: { file_path: path.join(tmp, 'src/foo.ts') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T06:00:03Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Working on it now.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T06:00:04Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'All done, tests pass.',
            numTurns: 3,
            durationMs: 8000,
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_trunc', eventsFile, tmp, tmp);

      // Exactly one round, orchestrator kind, recovered brief
      assert.equal(tr.rounds.length, 1);
      const r1 = tr.rounds[0];
      assert.equal(r1.prompt.kind, 'orchestrator');
      assert.ok(r1.prompt.text.length > 0);
      // All tool calls + intermediate note consolidated into one execution
      assert.deepEqual(actionsOf(r1).map((a) => a.kind), ['command', 'edit']);
      assert.deepEqual(textsOf(r1, 'commentary'), ['Working on it now.']);
      // Final answer is the completion finalText
      assert.deepEqual(textsOf(r1, 'conclusion'), ['All done, tests pass.']);
      // One orchestrator_brief entry was pushed for the recovered message
      const briefs = tr.entries.filter((e) => e.type === 'orchestrator_brief');
      assert.equal(briefs.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('does not duplicate Round 1 for echoed wrapped user message; rework vs followup start distinct rounds', () => {
    const tmp = makeTempDir('ws-tr-dedup-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const rawPrompt = 'Implement the thing';
      // orchestrator_brief event (new), then an echoed wrapped user message
      // containing the raw prompt (buildWorkerBrief wraps it).
      const wrappedEcho = `# Workstream Task Assignment (TASK-1)\nWorker ID: wrk_x\n\n## Task Brief\n${rawPrompt}\n\n## Mandatory Rules\n...`;

      const lines = [
        JSON.stringify({
          ts: '2026-12-25T07:00:00Z',
          type: 'orchestrator_brief',
          text: rawPrompt,
        }),
        JSON.stringify({
          ts: '2026-12-25T07:00:01Z',
          stream: 'stdout',
          raw: JSON.stringify({ type: 'message', role: 'user', text: wrappedEcho }),
        }),
        JSON.stringify({
          ts: '2026-12-25T07:00:02Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'a1',
            toolName: 'Execute',
            parameters: { command: 'ls' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T07:00:03Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Round 1 done.',
          }),
        }),
        // Orchestrator rework (not a direct user turn)
        JSON.stringify({
          ts: '2026-12-25T07:01:00Z',
          type: 'orchestrator_rework',
          text: 'Please also handle edge case X.',
        }),
        JSON.stringify({
          ts: '2026-12-25T07:01:01Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Edge case handled.',
          }),
        }),
        // Direct user follow-up
        JSON.stringify({
          ts: '2026-12-25T07:02:00Z',
          type: 'user_followup',
          text: 'Thanks, looks good.',
        }),
        JSON.stringify({
          ts: '2026-12-25T07:02:01Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Acknowledged.',
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_dedup', eventsFile, tmp, tmp);

      // 3 rounds: orchestrator brief, orchestrator rework, user followup
      assert.equal(tr.rounds.length, 3);
      assert.equal(tr.rounds[0].prompt.kind, 'orchestrator');
      assert.equal(tr.rounds[0].prompt.text, rawPrompt);
      assert.equal(tr.rounds[1].prompt.kind, 'orchestrator');
      assert.equal(tr.rounds[1].prompt.text, 'Please also handle edge case X.');
      assert.equal(tr.rounds[2].prompt.kind, 'user');
      assert.equal(tr.rounds[2].prompt.text, 'Thanks, looks good.');

      // The echoed wrapped user message must NOT have created a duplicate round.
      // orchestrator_rework also surfaces as an orchestrator_brief entry, so we
      // expect exactly 2 brief entries (initial brief + rework), not 3.
      const briefs = tr.entries.filter((e) => e.type === 'orchestrator_brief');
      assert.equal(briefs.length, 2);
      assert.equal(briefs[0].text, rawPrompt);
      assert.equal(briefs[1].text, 'Please also handle edge case X.');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('always yields at least one round even with no brief event', () => {
    const tmp = makeTempDir('ws-tr-nobrief-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T08:00:00Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'x1',
            toolName: 'Execute',
            parameters: { command: 'echo hi' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T08:00:01Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Running command.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T08:00:02Z',
          stream: 'stdout',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Finished.',
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_nobrief', eventsFile, tmp, tmp);
      assert.equal(tr.rounds.length, 1);
      assert.equal(tr.rounds[0].prompt.kind, 'orchestrator');
      assert.equal(tr.rounds[0].prompt.text, 'Task brief');
      assert.equal(actionsOf(tr.rounds[0]).length, 1);
      assert.deepEqual(textsOf(tr.rounds[0], 'conclusion'), ['Finished.']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('builds chronological segments that group consecutive tools between commentary', () => {
    const tmp = makeTempDir('ws-tr-timeline-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T09:00:00Z',
          type: 'orchestrator_brief',
          text: 'Build the feature',
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:01Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Let me inspect the repo first.',
          }),
        }),
        // Consecutive tool calls share one activity group
        JSON.stringify({
          ts: '2026-12-25T09:00:05Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'r1',
            toolName: 'read',
            parameters: { file_path: path.join(tmp, 'a.ts') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:06Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'r2',
            toolName: 'read_file',
            parameters: { file_path: path.join(tmp, 'b.ts') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:07Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 's1',
            toolName: 'grep',
            parameters: { pattern: 'foo' },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:20Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'e1',
            toolName: 'edit',
            parameters: { file_path: path.join(tmp, 'a.ts') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:25Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'r3',
            toolName: 'read',
            parameters: { file_path: path.join(tmp, 'c.ts') },
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:30Z',
          raw: JSON.stringify({
            type: 'message',
            role: 'assistant',
            text: 'Almost there.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T09:00:35Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Done — feature shipped.',
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_tl', eventsFile, tmp, tmp);
      assert.equal(tr.rounds.length, 1);
      const segments = tr.rounds[0].segments;
      assert.deepEqual(
        segments.map((seg) => seg.kind),
        ['commentary', 'activity', 'commentary', 'conclusion']
      );
      assert.deepEqual(actionsOf(tr.rounds[0]).map((a) => a.id), ['r1', 'r2', 's1', 'e1', 'r3']);
      assert.deepEqual(textsOf(tr.rounds[0], 'commentary'), [
        'Let me inspect the repo first.',
        'Almost there.',
      ]);
      assert.deepEqual(textsOf(tr.rounds[0], 'conclusion'), ['Done — feature shipped.']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('marks orchestrator_steer and user_steer rounds with prompt.isSteer', () => {
    const tmp = makeTempDir('ws-tr-steer-');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T10:00:00Z',
          type: 'orchestrator_brief',
          text: 'Initial task',
        }),
        JSON.stringify({
          ts: '2026-12-25T10:00:01Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Round 1 receipt.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T10:00:10Z',
          type: 'orchestrator_steer',
          text: 'Orchestrator changed direction',
        }),
        JSON.stringify({
          ts: '2026-12-25T10:00:11Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'Steered round receipt.',
          }),
        }),
        JSON.stringify({
          ts: '2026-12-25T10:00:20Z',
          type: 'user_steer',
          text: 'User steered mid-run',
        }),
        JSON.stringify({
          ts: '2026-12-25T10:00:21Z',
          raw: JSON.stringify({
            type: 'completion',
            finalText: 'User steer receipt.',
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_steer', eventsFile, tmp, tmp);
      assert.equal(tr.rounds.length, 3);

      assert.equal(tr.rounds[0].prompt.kind, 'orchestrator');
      assert.equal(tr.rounds[0].prompt.isSteer, undefined);

      assert.equal(tr.rounds[1].prompt.kind, 'orchestrator');
      assert.equal(tr.rounds[1].prompt.isSteer, true);
      assert.equal(tr.rounds[1].prompt.text, 'Orchestrator changed direction');

      assert.equal(tr.rounds[2].prompt.kind, 'user');
      assert.equal(tr.rounds[2].prompt.isSteer, true);
      assert.equal(tr.rounds[2].prompt.text, 'User steered mid-run');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('filters /tmp and out-of-worktree files from producedFiles, keeps in-worktree files', () => {
    const tmp = makeTempDir('ws-tr-filter-');
    // Worktree/outside roots are synthetic absolute paths outside os.tmpdir()
    // so the tmpdir filter does not swallow the in-worktree fixtures.
    const worktree = path.join(path.sep, 'srv', 'agy-ws', 'worktree-wrk_filter');
    const outsideDir = path.join(path.sep, 'srv', 'agy-ws', 'outside-wrk_filter');
    try {
      const eventsFile = path.join(tmp, 'events.jsonl');
      const lines = [
        JSON.stringify({
          ts: '2026-12-25T12:00:00Z',
          raw: JSON.stringify({ type: 'message', role: 'user', text: 'Brief' }),
        }),
        // In-worktree created file -> should appear
        JSON.stringify({
          ts: '2026-12-25T12:00:01Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f1',
            toolName: 'Create',
            parameters: { file_path: path.join(worktree, 'src', 'app.ts') },
          }),
        }),
        // Absolute /tmp scratch file -> skipped by tmpdir filter
        JSON.stringify({
          ts: '2026-12-25T12:00:02Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f2',
            toolName: 'Create',
            parameters: { file_path: '/tmp/scratch.txt' },
          }),
        }),
        // Absolute file inside os.tmpdir() -> skipped by tmpdir filter
        JSON.stringify({
          ts: '2026-12-25T12:00:03Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f3',
            toolName: 'Edit',
            parameters: { file_path: path.join(os.tmpdir(), 'tmp-scratch-xyz.txt') },
          }),
        }),
        // Absolute file outside the worktree root -> skipped by root check
        JSON.stringify({
          ts: '2026-12-25T12:00:04Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f4',
            toolName: 'Create',
            parameters: { file_path: path.join(outsideDir, 'stray.ts') },
          }),
        }),
        // In-worktree edited file -> should appear
        JSON.stringify({
          ts: '2026-12-25T12:00:05Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f5',
            toolName: 'Edit',
            parameters: { file_path: path.join(worktree, 'README.md') },
          }),
        }),
        // Relative path resolves inside worktree -> should appear
        JSON.stringify({
          ts: '2026-12-25T12:00:06Z',
          raw: JSON.stringify({
            type: 'tool_call',
            id: 'f6',
            toolName: 'Create',
            parameters: { file_path: 'docs/notes.md' },
          }),
        }),
      ];
      fs.writeFileSync(eventsFile, lines.join('\n') + '\n', 'utf8');

      const tr = parseWorkerTranscript('wrk_filter', eventsFile, worktree, worktree);
      const names = tr.producedFiles.map((f) => f.name).sort();
      assert.deepEqual(names, ['README.md', 'app.ts', 'notes.md']);
      assert.ok(!tr.producedFiles.some((f) => f.absPath.includes('/tmp/')));
      assert.ok(!tr.producedFiles.some((f) => f.absPath.startsWith(outsideDir)));
      // relativePath should be worktree-relative for in-worktree files
      const app = tr.producedFiles.find((f) => f.name === 'app.ts');
      assert.equal(app?.relativePath, path.join('src', 'app.ts'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('watch-worker script', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const scriptPath = path.join(repoRoot, 'scripts', 'watch-worker.mjs');

  function writeMeta(workspace: string, workerId: string, meta: Record<string, unknown>) {
    const runDir = path.join(workspace, '.workstream', 'runs', workerId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  }

  function runWatcher(
    workspace: string,
    workerId: string,
    extraArgs: string[] = []
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        'node',
        [scriptPath, workerId, '--workspace', workspace, ...extraArgs],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.stderr.on('data', (d) => (stderr += d.toString()));
      const killer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`watch-worker timed out; stderr=${stderr}`));
      }, 15000);
      child.on('error', (err) => {
        clearTimeout(killer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(killer);
        resolve({ code, stdout, stderr });
      });
    });
  }

  function runWaveWatcher(
    workspace: string,
    workerIds: string[],
    extraArgs: string[] = []
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        'node',
        [scriptPath, ...workerIds, '--workspace', workspace, ...extraArgs],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.stderr.on('data', (d) => (stderr += d.toString()));
      const killer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`watch-worker wave timed out; stderr=${stderr}`));
      }, 15000);
      child.on('error', (err) => {
        clearTimeout(killer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(killer);
        resolve({ code, stdout, stderr });
      });
    });
  }

  function writeRunningMeta(workspace: string, workerId: string, taskId: string) {
    writeMeta(workspace, workerId, {
      workerId,
      taskId,
      title: `Wave worker ${workerId}`,
      role: 'default',
      provider: 'codex',
      model: 'gpt-5-codex',
      reasoningEffort: 'high',
      status: 'running',
      failureReason: null,
      branchName: `ws/${workerId}`,
      latestActivity: 'Working...',
      orchestratorNotified: false,
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:00Z',
      finishedAt: null,
    });
  }

  function writeTerminalMeta(
    workspace: string,
    workerId: string,
    taskId: string,
    status: 'completed' | 'failed' | 'interrupted'
  ) {
    writeMeta(workspace, workerId, {
      workerId,
      taskId,
      title: `Wave worker ${workerId}`,
      role: 'default',
      provider: 'codex',
      model: 'gpt-5-codex',
      reasoningEffort: 'high',
      status,
      failureReason: status === 'failed' ? 'boom' : null,
      branchName: `ws/${workerId}`,
      latestActivity: status === 'completed' ? 'Done' : `Stopped: ${status}`,
      orchestratorNotified: false,
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:01Z',
      finishedAt: '2026-12-25T00:00:01Z',
    });
  }

  it('exits 0 and prints the structured summary when meta flips running -> completed', async () => {
    const tmp = makeTempDir('ws-watch-');
    try {
      const workerId = 'wrk_test01';
      writeMeta(tmp, workerId, {
        workerId,
        taskId: 'TASK-7',
        title: 'Watcher test',
        role: 'default',
        provider: 'codex',
        model: 'gpt-5-codex',
        reasoningEffort: 'high',
        status: 'running',
        failureReason: null,
        branchName: `ws/${workerId}`,
        latestActivity: 'Working...',
        orchestratorNotified: false,
        createdAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
        finishedAt: null,
      });

      // Flip to completed after ~150ms.
      setTimeout(() => {
        writeMeta(tmp, workerId, {
          workerId,
          taskId: 'TASK-7',
          title: 'Watcher test',
          role: 'default',
          provider: 'codex',
          model: 'gpt-5-codex',
          reasoningEffort: 'high',
          status: 'completed',
          failureReason: null,
          branchName: `ws/${workerId}`,
          latestActivity: 'Done',
          orchestratorNotified: false,
          createdAt: '2026-12-25T00:00:00Z',
          updatedAt: '2026-12-25T00:00:01Z',
          finishedAt: '2026-12-25T00:00:01Z',
        });
        const handoffsDir = path.join(tmp, '.workstream', 'handoffs');
        fs.mkdirSync(handoffsDir, { recursive: true });
        fs.writeFileSync(
          path.join(handoffsDir, `${workerId}.json`),
          JSON.stringify({
            workerId,
            taskId: 'TASK-7',
            timestamp: '2026-12-25T00:00:01Z',
            successState: 'success',
            returnToOrchestrator: true,
            handoff: {
              whatWasImplemented: 'Implemented the watcher script and verified exit codes.',
              whatWasLeftUndone: '',
              verification: { commandsRun: [] },
              discoveredIssues: [],
              salientSummary: 'Watcher exits 0 on completed with full summary.',
            },
          }),
          'utf8'
        );
      }, 150);

      const res = await runWatcher(tmp, workerId, ['--interval-ms', '50', '--timeout-sec', '5']);
      assert.equal(res.code, 0, `expected exit 0, got ${res.code}; stderr=${res.stderr}`);
      for (const key of [
        'WORKER_ID=',
        'TASK_ID=TASK-7',
        'STATUS=completed',
        'FAILURE_REASON=n/a',
        'PROVIDER=codex',
        'MODEL=gpt-5-codex',
        'BRANCH=ws/wrk_test01',
        'SALIENT_SUMMARY=Watcher exits 0 on completed with full summary.',
        'HANDOFF_PATH=',
      ]) {
        assert.ok(res.stdout.includes(key), `stdout missing "${key}"; got:\n${res.stdout}`);
      }
      assert.ok(res.stdout.includes(`${workerId}.json`), 'HANDOFF_PATH should point at handoff file');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('exits 1 when meta.json is missing', async () => {
    const tmp = makeTempDir('ws-watch-missing-');
    try {
      const res = await runWatcher(tmp, 'wrk_nope', [
        '--interval-ms',
        '50',
        '--timeout-sec',
        '2',
      ]);
      assert.equal(res.code, 1, `expected exit 1, got ${res.code}; stdout=${res.stdout}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('wave barrier exits 0 with all_completed after staggered completions', async () => {
    const tmp = makeTempDir('ws-watch-wave-all-');
    try {
      const workerA = 'wrk_wave_a';
      const workerB = 'wrk_wave_b';
      writeRunningMeta(tmp, workerA, 'TASK-1');
      writeRunningMeta(tmp, workerB, 'TASK-2');

      // Staggered: B completes ~200ms before A.
      setTimeout(() => writeTerminalMeta(tmp, workerB, 'TASK-2', 'completed'), 150);
      setTimeout(() => writeTerminalMeta(tmp, workerA, 'TASK-1', 'completed'), 400);

      const res = await runWaveWatcher(tmp, [workerA, workerB], [
        '--mode',
        'barrier',
        '--tail-grace-sec',
        '0',
        '--interval-ms',
        '50',
        '--timeout-sec',
        '10',
      ]);
      assert.equal(res.code, 0, `expected exit 0, got ${res.code}; stderr=${res.stderr}`);
      assert.ok(res.stdout.includes('WAVE_REASON=all_completed'), `missing all_completed; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_COMPLETED=2'), `missing WAVE_COMPLETED=2; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_TOTAL=2'), `missing WAVE_TOTAL=2; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes(`WORKER_ID=${workerA}`), `missing worker A block; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes(`WORKER_ID=${workerB}`), `missing worker B block; got:\n${res.stdout}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('wave barrier exits 0 with fail_fast when one worker fails while another runs', async () => {
    const tmp = makeTempDir('ws-watch-wave-fail-');
    try {
      const workerA = 'wrk_wave_fail_a';
      const workerB = 'wrk_wave_fail_b';
      writeRunningMeta(tmp, workerA, 'TASK-1');
      writeRunningMeta(tmp, workerB, 'TASK-2');

      // A fails quickly; B stays running the whole time.
      setTimeout(() => writeTerminalMeta(tmp, workerA, 'TASK-1', 'failed'), 150);

      const res = await runWaveWatcher(tmp, [workerA, workerB], [
        '--mode',
        'barrier',
        '--interval-ms',
        '50',
        '--timeout-sec',
        '10',
      ]);
      assert.equal(res.code, 0, `expected exit 0, got ${res.code}; stderr=${res.stderr}`);
      assert.ok(res.stdout.includes('WAVE_REASON=fail_fast'), `missing fail_fast; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_FAILED=1'), `missing WAVE_FAILED=1; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_RUNNING=1'), `missing WAVE_RUNNING=1; got:\n${res.stdout}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('wave barrier exits 0 with tail_grace after first completion plus grace window', async () => {
    const tmp = makeTempDir('ws-watch-wave-tail-');
    try {
      const workerA = 'wrk_wave_tail_a';
      const workerB = 'wrk_wave_tail_b';
      writeRunningMeta(tmp, workerA, 'TASK-1');
      writeRunningMeta(tmp, workerB, 'TASK-2');

      // A completes; B keeps running so tail grace must settle the wave.
      setTimeout(() => writeTerminalMeta(tmp, workerA, 'TASK-1', 'completed'), 100);

      const res = await runWaveWatcher(tmp, [workerA, workerB], [
        '--mode',
        'barrier',
        '--tail-grace-sec',
        '0.2',
        '--interval-ms',
        '50',
        '--timeout-sec',
        '10',
      ]);
      assert.equal(res.code, 0, `expected exit 0, got ${res.code}; stderr=${res.stderr}`);
      assert.ok(res.stdout.includes('WAVE_REASON=tail_grace'), `missing tail_grace; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_COMPLETED=1'), `missing WAVE_COMPLETED=1; got:\n${res.stdout}`);
      assert.ok(res.stdout.includes('WAVE_RUNNING=1'), `missing WAVE_RUNNING=1; got:\n${res.stdout}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects invalid numeric options with exit 1 and a message naming the option', async () => {
    const tmp = makeTempDir('ws-watch-args-');
    try {
      // A terminal worker: without validation every case below would exit 0.
      writeTerminalMeta(tmp, 'wrk_args', 'TASK-1', 'completed');
      const cases: Array<[string[], RegExp]> = [
        [['--interval-ms', 'abc'], /invalid --interval-ms: expected a number > 0.*got "abc"/],
        [['--interval-ms', '0'], /invalid --interval-ms: .*got "0"/],
        [['--interval-ms', '2147483648'], /invalid --interval-ms: .*<= 2147483647, got "2147483648"/],
        [['--timeout-sec', '-5'], /invalid --timeout-sec: expected a number > 0, got "-5"/],
        [['--timeout-sec', 'Infinity'], /invalid --timeout-sec: .*got "Infinity"/],
        [['--timeout-sec', ''], /invalid --timeout-sec: .*got ""/],
        [['--timeout-sec', '--fail-fast'], /invalid --timeout-sec: .*got "--fail-fast"/],
        [['--tail-grace-sec', '-1'], /invalid --tail-grace-sec: expected a number >= 0, got "-1"/],
        [['--tail-grace-sec'], /invalid --tail-grace-sec: .*got no value/],
      ];
      for (const [extraArgs, message] of cases) {
        const res = await runWatcher(tmp, 'wrk_args', extraArgs);
        assert.equal(res.code, 1, `${extraArgs.join(' ')}: expected exit 1, got ${res.code}`);
        assert.match(res.stderr, message);
        assert.equal(res.stdout, '');
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('watches and counts repeated worker ids once', async () => {
    const tmp = makeTempDir('ws-watch-dup-');
    try {
      const workerA = 'wrk_dup_a';
      const workerB = 'wrk_dup_b';
      writeTerminalMeta(tmp, workerA, 'TASK-1', 'completed');
      writeTerminalMeta(tmp, workerB, 'TASK-2', 'completed');

      const wave = await runWaveWatcher(tmp, [workerA, workerB, workerA]);
      assert.equal(wave.code, 0, `stderr=${wave.stderr}`);
      assert.match(wave.stdout, /^WAVE_TOTAL=2$/m);
      assert.match(wave.stdout, /^WAVE_COMPLETED=2$/m);
      assert.deepEqual(wave.stdout.match(/^WORKER_ID=.*$/gm), [
        `WORKER_ID=${workerA}`,
        `WORKER_ID=${workerB}`,
      ]);

      // One distinct id keeps the single-worker output contract.
      const single = await runWaveWatcher(tmp, [workerA, workerA]);
      assert.equal(single.code, 0, `stderr=${single.stderr}`);
      assert.match(single.stdout, /^WORKER_ID=wrk_dup_a$/m);
      assert.doesNotMatch(single.stdout, /^WAVE_/m);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('GitHub Project state migration', () => {
  it('migrates legacy state.rail to state.githubProject and strips rail on save', () => {
    const tmp = makeTempDir('ws-migrate-');
    try {
      const project = path.join(tmp, 'project');
      fs.mkdirSync(path.join(project, '.workstream'), { recursive: true });
      const dataDir = path.join(tmp, 'plugin-data');

      const legacyRail = {
        enabled: true,
        owner: 'iceginqxf-rgb',
        repo: 'harness-workstream',
        projectNumber: 11,
        projectId: 'PVT_kwDOExample',
        projectTitle: 'Workstream Board',
        statusFieldId: 'PVSF_status',
        statusOptions: { Todo: 'opt_todo', 'In Progress': 'opt_ip' },
        priorityFieldId: 'PVSF_prio',
        priorityOptions: { High: 'prio_high' },
        autoSyncOnTaskUpdate: true,
        lastSyncedAt: '2026-12-01T00:00:00Z',
        lastError: null,
      };
      fs.writeFileSync(
        path.join(project, '.workstream', 'state.json'),
        JSON.stringify({
          active: true,
          title: 'Legacy Project',
          workspaceRoot: project,
          workstreamDir: path.join(project, '.workstream'),
          orchestratorConversationId: 'conv-1',
          rail: legacyRail,
          createdAt: '2026-11-01T00:00:00Z',
          updatedAt: '2026-11-01T00:00:00Z',
        }),
        'utf8'
      );

      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      const state = store.getState();
      assert.equal(state.githubProject.enabled, true);
      assert.equal(state.githubProject.owner, 'iceginqxf-rgb');
      assert.equal(state.githubProject.repo, 'harness-workstream');
      assert.equal(state.githubProject.projectNumber, 11);
      assert.equal(state.githubProject.projectId, 'PVT_kwDOExample');
      assert.equal(state.githubProject.statusFieldId, 'PVSF_status');
      assert.equal(state.githubProject.statusOptions?.Todo, 'opt_todo');
      // Legacy key must not leak through the typed state.
      assert.equal((state as unknown as Record<string, unknown>).rail, undefined);

      // saveState writes back without the legacy `rail` key.
      store.saveState({ active: true });
      const raw = JSON.parse(
        fs.readFileSync(path.join(project, '.workstream', 'state.json'), 'utf8')
      ) as Record<string, unknown>;
      assert.equal(raw.rail, undefined);
      const gh = raw.githubProject as Record<string, unknown>;
      assert.equal(gh.projectNumber, 11);
      assert.equal(gh.owner, 'iceginqxf-rgb');
      assert.equal(gh.repo, 'harness-workstream');
      assert.equal(gh.projectId, 'PVT_kwDOExample');
      assert.equal(gh.statusFieldId, 'PVSF_status');
      assert.deepEqual(gh.statusOptions, { Todo: 'opt_todo', 'In Progress': 'opt_ip' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prefers githubProject over legacy rail when both exist', () => {
    const tmp = makeTempDir('ws-migrate2-');
    try {
      const project = path.join(tmp, 'project');
      fs.mkdirSync(path.join(project, '.workstream'), { recursive: true });
      const dataDir = path.join(tmp, 'plugin-data');

      fs.writeFileSync(
        path.join(project, '.workstream', 'state.json'),
        JSON.stringify({
          active: true,
          title: 'Both',
          workspaceRoot: project,
          workstreamDir: path.join(project, '.workstream'),
          rail: { enabled: true, projectNumber: 99, owner: 'old', repo: 'old' },
          githubProject: { enabled: true, projectNumber: 11, owner: 'new', repo: 'new' },
          createdAt: '2026-11-01T00:00:00Z',
          updatedAt: '2026-11-01T00:00:00Z',
        }),
        'utf8'
      );

      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      const state = store.getState();
      assert.equal(state.githubProject.projectNumber, 11);
      assert.equal(state.githubProject.owner, 'new');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('stripRawHandoffJson', () => {
  const handoffJson = {
    successState: 'success',
    returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Implemented the thing with enough detail to pass validation.',
      whatWasLeftUndone: '',
      verification: { commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'ok' }] },
      discoveredIssues: [],
      salientSummary: 'Done.',
    },
  };

  it('returns empty string for a bare pretty-printed Handoff JSON object', () => {
    const text = JSON.stringify(handoffJson, null, 2);
    assert.equal(stripRawHandoffJson(text), '');
  });

  it('returns empty string for a single-line bare Handoff JSON object', () => {
    const text = JSON.stringify(handoffJson);
    assert.equal(stripRawHandoffJson(text), '');
  });

  it('returns empty string for a fenced ```json Handoff block', () => {
    const text = '```json\n' + JSON.stringify(handoffJson, null, 2) + '\n```';
    assert.equal(stripRawHandoffJson(text), '');
  });

  it('returns empty string for a fenced ``` (no lang) Handoff block', () => {
    const text = '```\n' + JSON.stringify(handoffJson) + '\n```';
    assert.equal(stripRawHandoffJson(text), '');
  });

  it('preserves human Markdown and strips a trailing raw Handoff JSON', () => {
    const human =
      'All done — implemented the feature and verified it.\n\n' +
      '- Added `stripRawHandoffJson` helper\n' +
      '- Updated receipts to prefer human prose\n';
    const text = human + '\n' + JSON.stringify(handoffJson, null, 2);
    const out = stripRawHandoffJson(text);
    assert.ok(out.includes('All done'));
    assert.ok(out.includes('stripRawHandoffJson'));
    assert.ok(!out.includes('"successState"'));
    assert.ok(!out.includes('"handoff"'));
  });

  it('preserves human Markdown and strips a trailing fenced Handoff JSON', () => {
    const human = 'Summary paragraph.\n\n- bullet one\n- bullet two\n';
    const text = human + '\n```json\n' + JSON.stringify(handoffJson) + '\n```\n';
    const out = stripRawHandoffJson(text);
    assert.ok(out.includes('Summary paragraph'));
    assert.ok(out.includes('bullet one'));
    assert.ok(!out.includes('successState'));
  });

  it('leaves ordinary JSON code blocks untouched', () => {
    const text =
      'Here is config:\n\n```json\n{ "name": "demo", "version": 1 }\n```\n\nDone.';
    const out = stripRawHandoffJson(text);
    assert.equal(out, text.trim());
  });

  it('leaves inline JSON mentions in prose untouched', () => {
    const text = 'The payload {"successState":"success","handoff":{"x":1}} was logged.';
    const out = stripRawHandoffJson(text);
    assert.equal(out, text);
  });

  it('strips "Handoff written to ..." boilerplate lines', () => {
    const text =
      'Work complete.\nHandoff written to `/tmp/handoffs/wrk_1.json`.\nMore prose.';
    const out = stripRawHandoffJson(text);
    assert.ok(!out.includes('Handoff written to'));
    assert.ok(out.includes('Work complete'));
    assert.ok(out.includes('More prose'));
  });

  it('collapses 3+ newlines to 2 and trims', () => {
    const text = 'a\n\n\n\nb';
    assert.equal(stripRawHandoffJson(text), 'a\n\nb');
  });

  it('handles Handoff JSON with escaped quotes inside strings', () => {
    const tricky = {
      ...handoffJson,
      handoff: {
        ...handoffJson.handoff,
        whatWasImplemented: 'Used \\"quotes\\" and \\n newlines inside.',
      },
    };
    const text = JSON.stringify(tricky, null, 2);
    assert.equal(stripRawHandoffJson(text), '');
  });
});

describe('buildWorkerBrief finalResponseAsJson', () => {
  const base = {
    workerId: 'wrk_t',
    taskId: 'TASK-1',
    prompt: 'Do the thing.',
    sharedDir: '/tmp/shared',
    handoffOutputPath: '/tmp/handoffs/wrk_t.json',
    handoffSchemaPath: '/tmp/schema.json',
    lastMessagePath: '/tmp/last.txt',
  };

  it('default instructs writing JSON to handoffOutputPath and returning Markdown', () => {
    const brief = buildWorkerBrief(base);
    assert.ok(brief.includes('/tmp/handoffs/wrk_t.json'));
    assert.ok(/human-readable Markdown/i.test(brief));
    assert.ok(/Do NOT paste the raw Handoff JSON/i.test(brief));
    assert.ok(!/--output-schema/.test(brief));
  });

  it('both modes include the language-mirroring rule matching the Task Brief language', () => {
    for (const brief of [
      buildWorkerBrief(base),
      buildWorkerBrief({ ...base, finalResponseAsJson: true }),
    ]) {
      assert.ok(/Language mirroring/i.test(brief));
      assert.ok(/SAME language as the Task Brief/i.test(brief));
      assert.ok(/whatWasImplemented/.test(brief));
      assert.ok(/salientSummary/.test(brief));
    }
  });

  it('finalResponseAsJson: true instructs returning JSON matching --output-schema', () => {
    const brief = buildWorkerBrief({ ...base, finalResponseAsJson: true });
    assert.ok(/--output-schema/.test(brief));
    assert.ok(/final response/i.test(brief));
    assert.ok(/JSON object/i.test(brief));
  });
});

describe('MarkdownView', () => {
  const render = (text: string) =>
    renderToStaticMarkup(createElement(MarkdownView, { text }));

  it('renders **`code`** as strong>code with zero literal backticks', () => {
    const html = render('See **`ui/App.tsx`** for details.');
    assert.ok(html.includes('<strong><code class="ws-inline-code">ui/App.tsx</code></strong>'));
    assert.ok(!html.includes('`'));
  });

  it('preserves ordered list start number via <ol start>', () => {
    const html = render('3. third\n4. fourth');
    assert.ok(/<ol start="3" class="ws-md-ol">/.test(html));
    assert.ok(html.includes('third'));
    assert.ok(html.includes('fourth'));
  });

  it('keeps ordered list continuous across bullet sub-items between numbers', () => {
    // "1. ...", "- sub", "2. ..." must stay one <ol> with sequential numbering
    const html = render('1. first\n- sub note\n2. second');
    const olMatches = html.match(/<ol[^>]*>/g) || [];
    assert.equal(olMatches.length, 1);
    assert.ok(/<ol start="1" class="ws-md-ol">/.test(html));
    // bullet sub-item rendered as nested <ul> inside first <li>
    assert.ok(html.includes('ws-md-sub'));
    assert.ok(html.indexOf('first') < html.indexOf('sub note') && html.indexOf('sub note') < html.indexOf('second'));
  });

  it('keeps ordered list continuous across blank lines before next number', () => {
    const html = render('1. first\n\n2. second');
    const olMatches = html.match(/<ol[^>]*>/g) || [];
    assert.equal(olMatches.length, 1);
  });

  it('markdown-style repeated "1." items stay in one ordered list', () => {
    const html = render('1. alpha\n1. beta\n1. gamma');
    const olMatches = html.match(/<ol[^>]*>/g) || [];
    assert.equal(olMatches.length, 1);
    const liCount = (html.match(/<li>/g) || []).length;
    assert.equal(liCount, 3);
  });
});
