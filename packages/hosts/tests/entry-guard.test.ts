import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import { QuestionsSchema, WorkerSkillsSchema } from '../../core/server/schemas.js';
import { WorkstreamStore, writeActiveWorkspaceContext } from '../../core/server/storage.js';
import type { WorkstreamSnapshot } from '../../core/server/types.js';
import { KnownProjectList } from '../../ui/components/KnownProjectList.js';

// SettingsTab imports icon files, which only Vite can load.
registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg') ? { format: 'module', source: 'export default ""', shortCircuit: true } : next(url, context),
});
const { SettingsTab } = await import('../../ui/components/SettingsTab.js');

const repoRoot = path.resolve(import.meta.dirname, '..');

interface Fixture {
  dataDir: string;
  home: string;
  tmpdir: string;
  /** Initialized project recorded in active-context.json. */
  lastActive: string;
  /** Initialized project the server process is started in. */
  cwdProject: string;
}

function transportFor(fx: Fixture) {
  return new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), path.join(repoRoot, '../core/server', 'index.ts')],
    cwd: fx.cwdProject,
    stderr: 'pipe',
    env: {
      ...(process.env as Record<string, string>),
      HOME: fx.home,
      TMPDIR: fx.tmpdir,
      WORKSTREAM_DATA_DIR: fx.dataDir,
      PLUGIN_DATA: fx.dataDir,
    },
  });
}

async function withServer(
  /** `hostRoot` declares the roots capability; returning null reports no roots. */
  opts: { hostRoot?: (fx: Fixture) => string | null },
  run: (ctx: {
    fx: Fixture;
    snapshot: (name: string, args?: Record<string, unknown>) => Promise<WorkstreamSnapshot>;
    call: Client['callTool'];
    listTools: Client['listTools'];
    stderr: () => string;
  }) => Promise<void>
): Promise<void> {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ws-entry-')));
  const fx: Fixture = {
    dataDir: path.join(tmp, 'data'),
    home: path.join(tmp, 'home'),
    tmpdir: path.join(tmp, 'tmpdir'),
    lastActive: path.join(tmp, 'last-active'),
    cwdProject: path.join(tmp, 'cwd-project'),
  };
  for (const dir of Object.values(fx)) fs.mkdirSync(dir, { recursive: true });
  for (const project of [fx.lastActive, fx.cwdProject]) {
    new WorkstreamStore({ workspaceRoot: project, pluginDataDir: fx.dataDir }).initializeProject();
  }
  writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });

  const client = new Client(
    { name: 'entry-guard-test', version: '0.0.0' },
    { capabilities: opts.hostRoot ? { roots: {} } : {} }
  );
  if (opts.hostRoot) {
    const hostRoot = opts.hostRoot(fx);
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: hostRoot ? [{ uri: pathToFileURL(hostRoot).href }] : [],
    }));
  }
  const transport = transportFor(fx);
  let stderr = '';
  transport.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  try {
    await client.connect(transport);
    await run({
      fx,
      call: client.callTool.bind(client),
      listTools: client.listTools.bind(client),
      snapshot: async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args });
        assert.notEqual(res.isError, true, JSON.stringify(res.content));
        return res.structuredContent as unknown as WorkstreamSnapshot;
      },
      stderr: () => stderr,
    });
  } finally {
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

it('open_workstream hides the floating composer in the auxiliary pane', async () => {
  await withServer({}, async ({ listTools }) => {
    const { tools } = await listTools();
    const entry = tools.find((tool) => tool.name === 'open_workstream');
    const ui = entry?._meta?.['com.google.antigravity/ui'] as {
      entrypoints?: { type: string; hideFloatingComposer?: boolean }[];
    } | undefined;
    const pane = ui?.entrypoints?.find((item) => item.type === 'aux_pane');
    assert.equal(pane?.hideFloatingComposer, true);
  });
});

it('publishes closed tool inputs and keeps transformed arguments usable over stdio', async () => {
  await withServer({}, async ({ listTools, call }) => {
    const { tools } = await listTools();
    assert.ok(tools.length >= 43);
    const schemas = new Map(tools.map(tool => [tool.name, tool.inputSchema]));
    for (const { name, inputSchema } of tools) {
      assert.equal(inputSchema.type, 'object', name);
      if (Object.keys(inputSchema.properties ?? {}).length) {
        assert.equal(inputSchema.additionalProperties, false, name);
      }
      if (inputSchema.required?.length) {
        const result = await call({ name, arguments: {} });
        assert.equal(result.isError, true, name);
        assert.match(JSON.stringify(result.content), /Input validation error/);
      }
    }
    const handoff = schemas.get('submit_handoff')!;
    assert.deepEqual(handoff.required, ['workerId', 'taskId', 'successState', 'returnToOrchestrator', 'handoff']);
    assert.deepEqual(handoff.properties?.commitId, { type: ['string', 'null'] });
    assert.equal((schemas.get('spawn_worker')!.properties?.skills as { maxItems: number }).maxItems, 5);
    assert.deepEqual(schemas.get('get_worker_logs')!.properties?.tail, { type: 'integer', minimum: 1, maximum: 500 });
  });
});

it('publishes mergeAction on both Inbox tools and persists it through finalize_task_review', async () => {
  await withServer({}, async ({ fx, listTools, call }) => {
    const { tools } = await listTools();
    const queue = tools.find(tool => tool.name === 'queue_ask_user')!;
    const finalize = tools.find(tool => tool.name === 'finalize_task_review')!;
    assert.match(finalize.description ?? '', /question\.mergeAction/);
    type QuestionSchema = { properties: { mergeAction: { properties: Record<string, unknown>; required: string[] } } };
    const questions = queue.inputSchema.properties?.questions as { items: QuestionSchema };
    const question = finalize.inputSchema.properties?.question as QuestionSchema;
    for (const schema of [questions.items, question]) {
      const action = schema.properties.mergeAction;
      for (const field of ['optionIndex', 'repo', 'prNumbers']) {
        assert.ok(action.properties[field], field);
        assert.ok(action.required.includes(field), field);
      }
    }

    const workspaceRoot = fx.cwdProject;
    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: fx.dataDir });
    const taskId = store.createTask({ title: 'review' }).id;
    const prUrl = 'https://github.com/acme/widgets/pull/12';
    const mergeAction = { optionIndex: 0, repo: 'acme/widgets', prNumbers: [12] };
    const result = await call({ name: 'finalize_task_review', arguments: {
      workspaceRoot, taskId, summary: 'review', prUrl,
      question: { header: '审批', question: '是否合并 PR #12？', context: prUrl, options: ['合并', '暂缓'], mergeAction },
    } });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const [card] = store.listQuestionSets();
    assert.equal(card.taskId, taskId);
    assert.deepEqual(card.questions[0].mergeAction, mergeAction);
  });
});

it('validates task maps, sparse role overrides and error paths through the SDK', async () => {
  await withServer({}, async ({ fx, call }) => {
    const workspaceRoot = fx.cwdProject;
    const invoke = (name: string, args: Record<string, unknown>) =>
      call({ name, arguments: { workspaceRoot, ...args } });
    const fields = { label: 'one', count: 2, enabled: false, tags: ['a'] };
    const created = await invoke('create_task', { title: 'test', fields });
    assert.notEqual(created.isError, true, JSON.stringify(created.content));
    const { task } = created.structuredContent as { task: { id: string; fields: typeof fields } };
    assert.deepEqual(task.fields, fields);
    const updated = await invoke('update_task', { taskId: task.id, fields: { count: null, enabled: true } });
    assert.notEqual(updated.isError, true, JSON.stringify(updated.content));
    assert.deepEqual((updated.structuredContent as { task: { fields: unknown } }).task.fields,
      { label: 'one', enabled: true, tags: ['a'] });

    const profile = { provider: 'codex', model: 'custom', reasoningEffort: 'high' };
    const patch = (roleOverrides: object) => invoke('app_update_worker_profile', { roleOverrides });
    assert.notEqual((await patch({ review: profile, research: profile })).isError, true);
    const cleared = await patch({ review: null });
    assert.notEqual(cleared.isError, true, JSON.stringify(cleared.content));
    assert.deepEqual((cleared.structuredContent as WorkstreamSnapshot).profiles.roleOverrides,
      { research: profile });

    for (const [name, args, message] of [
      ['create_task', {}, 'Required at title'],
      ['create_task', { title: '' }, 'String must contain at least 1 character(s) at title'],
      ['create_task', { title: 'test', fields: { count: null } }, 'Invalid input at fields.count'],
      ['get_worker_logs', { workerId: 'w', tail: 1.5 }, 'Expected integer, received float at tail'],
      ['app_update_worker_profile', { roleOverrides: { default: null } }, "received 'default' at roleOverrides.default"],
      ['submit_handoff', { handoff: { salientSummary: 'short' } },
        'salientSummary must be at least 10 characters at handoff.salientSummary'],
    ] as const) {
      const result = await invoke(name, args);
      assert.equal(result.isError, true, name);
      assert.ok(JSON.stringify(result.content).includes(message), JSON.stringify(result.content));
    }
  });
});

it('preserves PR URL input and rejects invalid and full-width-space-prefixed URLs', async () => {
  await withServer({}, async ({ fx, call }) => {
    const workspaceRoot = fx.cwdProject;
    for (const name of ['spawn_validator', 'finalize_task_review']) {
      for (const prUrl of ['invalid', '\u3000https://example.org/pull/1']) {
        const result = await call({ name, arguments: { workspaceRoot, taskId: 'missing', summary: 'review', prUrl } });
        assert.equal(result.isError, true);
        assert.match(JSON.stringify(result.content), /Invalid url at prUrl/);
      }
    }
    const created = await call({ name: 'create_task', arguments: { workspaceRoot, title: 'review' } });
    const taskId = (created.structuredContent as { task: { id: string } }).task.id;
    const prUrl = ' https://example.org/pull/1 ';
    const result = await call({
      name: 'finalize_task_review', arguments: { workspaceRoot, taskId, summary: 'review', prUrl },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const { task } = result.structuredContent as { task: { links: { pr_url?: string }[] } };
    assert.ok(task.links.some(link => link.pr_url === prUrl));
  });
});

it('matches compound stdio diagnostics captured from cd1d10c (Zod 3)', async () => {
  await withServer({}, async ({ call }) => {
    const question = { header: 'a', question: 'q', context: 'context', options: ['a'] };
    for (const [name, args, lines] of [
      ['create_task', { title: 't', links: [{ session_id: 's', pr_url: 'https://example.org' }] }, [
        "Unrecognized key(s) in object: 'pr_url' at links[0]",
      ]],
      ['update_task', { taskId: 'missing', addLinks: [{ session_id: '', pr_url: 'invalid' }] }, [
        'String must contain at least 1 character(s) at addLinks[0].session_id',
        "Unrecognized key(s) in object: 'pr_url' at addLinks[0]",
      ]],
      ['spawn_validator', { taskId: 'missing', skills: ['?', 'b', 'c', 'd', 'e', '?'] }, [
        'Array must contain at most 5 element(s) at skills',
        'Invalid at skills[0]',
        'Invalid at skills[5]',
      ]],
      ['queue_ask_user', { questions: [question, question, question, question, { ...question, context: '' }] }, [
        'Array must contain at most 4 element(s) at questions',
        'Each question MUST include context explaining why you are asking at questions[4].context',
      ]],
      ['app_update_worker_profile', { roleOverrides: { default: { model: '' }, review: false } }, [
        "Invalid enum value. Expected 'implementation' | 'review' | 'research' | 'verification', received 'default' at roleOverrides.default",
        'Required at roleOverrides.default.provider',
        'String must contain at least 1 character(s) at roleOverrides.default.model',
        'Required at roleOverrides.default.reasoningEffort',
        'Expected object, received boolean at roleOverrides.review',
      ]],
    ] as const) {
      const result = await call({ name, arguments: args });
      assert.equal(result.isError, true, name);
      assert.deepEqual(result.content, [{
        type: 'text',
        text: `MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${lines.join('\n')}`,
      }]);
    }
  });
});

it('matches cd1d10c stdio responses when strings and arrays are interchanged', async () => {
  await withServer({}, async ({ call }) => {
    const question = { header: 'a', question: 'q', context: 'context', options: ['a'] };
    for (const [name, args, lines] of [
      ['create_task', { title: [] }, ['Expected string, received array at title']],
      ['queue_ask_user', { questions: '' }, ['Expected array, received string at questions']],
      ['queue_ask_user', { questions: '12345' }, ['Expected array, received string at questions']],
      ['spawn_validator', { taskId: 'missing', skills: 'abcdef' }, ['Expected array, received string at skills']],
      ['queue_ask_user', { questions: [{ ...question, header: Array(21).fill('a'), context: [], options: '' }] }, [
        'Expected string, received array at questions[0].header',
        'Expected string, received array at questions[0].context',
        'Expected array, received string at questions[0].options',
      ]],
      ['queue_ask_user', { questions: [
        { ...question, options: ['', []] }, question, question, question, { ...question, header: [] },
      ] }, [
        'Array must contain at most 4 element(s) at questions',
        'String must contain at least 1 character(s) at questions[0].options[0]',
        'Expected string, received array at questions[0].options[1]',
        'Expected string, received array at questions[4].header',
      ]],
    ] as const) {
      const result = await call({ name, arguments: args });
      assert.deepEqual(result, {
        isError: true,
        content: [{
          type: 'text',
          text: `MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${lines.join('\n')}`,
        }],
      });
    }
  });
});

it('never inspects array elements beyond the first excess skill or question', () => {
  for (const [schema, max] of [[WorkerSkillsSchema, 5], [QuestionsSchema, 4]] as const) {
    const input = new Array(100_000);
    Object.defineProperty(input, max + 1, { get: () => assert.fail('read past the diagnostic limit') });
    const result = schema.safeParse(input);
    assert.equal(result.success, false);
    assert.equal(result.error.issues[0].code, 'too_big');
    assert.equal(result.error.issues.length, max + 2);
  }
});

describe('sidebar profile writes', () => {
  const name = 'app_update_worker_profile';
  const file = (root: string) => path.join(root, '.workstream', 'profiles.json');

  it('requires an explicit initialized root even with host roots, active context and cwd', async () => {
    await withServer({ hostRoot: fx => fx.lastActive }, async ({ fx, call, snapshot }) => {
      const global = path.join(fx.dataDir, 'profiles.json');
      const fresh = path.join(fx.home, 'fresh');
      fs.mkdirSync(fresh);
      const template = '{"delegationMode":"extreme","uiLanguage":"en"}';
      fs.writeFileSync(global, template);
      for (const workspaceRoot of [undefined, '', '.', fx.home, fresh, path.join(fresh, 'missing')]) {
        for (const patch of [{ delegationMode: 'balanced', uiLanguage: 'ja' },
          { autoNotifyOrchestrator: false }, { roleOverrides: { review: null } }]) {
          assert.equal((await call({ name, arguments: { workspaceRoot, ...patch } })).isError, true);
        }
      }
      assert.equal((await call({ name, arguments: {
        workspaceRoot: fx.cwdProject, roleOverrides: { unknown: null },
      } })).isError, true);
      await call({ name, arguments: { workspaceRoot: fx.cwdProject } });
      assert.equal(read(global), template);
      assert.equal(read(file(fx.cwdProject)), null);
      assert.equal(read(file(fx.lastActive)), null);
      assert.equal((await snapshot('app_get_snapshot', { workspaceRoot: fresh })).profiles.delegationMode, 'extreme');
      await snapshot(name, { workspaceRoot: fresh, uiLanguage: 'ja' });
      assert.equal(fs.existsSync(path.join(fresh, '.workstream')), false);
      assert.equal(JSON.parse(read(global)!).uiLanguage, 'ja');
      assert.equal(JSON.parse(read(global)!).delegationMode, 'extreme');
    });
  });

  it('isolates two MCP processes through interleaved writes, language changes and restart', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      const a = fx.lastActive;
      const b = fx.cwdProject;
      const global = path.join(fx.dataDir, 'profiles.json');
      const profile = { provider: 'codex', model: 'custom-b', reasoningEffort: 'high' };
      const template = JSON.stringify({ defaultProfile: { ...profile, model: 'template' }, delegationMode: 'balanced' });
      fs.writeFileSync(global, template);
      const left = () => snapshot('app_get_snapshot', { workspaceRoot: a });
      for (const first of [true, false]) {
        const client = new Client({ name: 'panel-b', version: '1' });
        try {
          await client.connect(transportFor(fx));
          const right = async (tool: string, patch = {}) => {
            const result = await client.callTool({ name: tool, arguments: { workspaceRoot: b, ...patch } });
            assert.notEqual(result.isError, true, JSON.stringify(result.content));
            return result.structuredContent as unknown as WorkstreamSnapshot;
          };
          if (first) {
            await Promise.all([
              snapshot(name, { workspaceRoot: a, delegationMode: 'extreme', autoNotifyOrchestrator: false }),
              right(name, { defaultProfile: profile, roleOverrides: { review: profile } }),
            ]);
            assert.equal(read(global), template);
            assert.equal(JSON.parse(read(file(a))!).defaultProfile.model, 'template');
            assert.deepEqual(JSON.parse(read(file(b))!).defaultProfile, profile);
            const before = [read(file(a)), read(file(b))];
            await right(name, { uiLanguage: 'ja' });
            assert.deepEqual([read(file(a)), read(file(b))], before);
          }
          const [l, r] = await Promise.all([left(), right('app_get_snapshot')]);
          assert.deepEqual([l.state.workspaceRoot, r.state.workspaceRoot], [a, b]);
          assert.deepEqual([l.profiles.uiLanguage, r.profiles.uiLanguage], ['ja', 'ja']);
          assert.deepEqual([l.profiles.delegationMode, r.profiles.delegationMode], ['extreme', 'balanced']);
          assert.deepEqual([l.profiles.autoNotifyOrchestrator, r.profiles.autoNotifyOrchestrator], [false, true]);
          assert.deepEqual([l.profiles.roleOverrides, r.profiles.roleOverrides], [{}, { review: profile }]);
          assert.deepEqual((await snapshot('app_get_snapshot', { workspaceRoot: b })).profiles, r.profiles);
        } finally {
          await client.close();
        }
      }
      const before = read(file(b));
      await snapshot(name, { workspaceRoot: a, uiLanguage: 'fr', delegationMode: 'default' });
      assert.equal(read(file(b)), before);
      assert.equal(JSON.parse(read(file(a))!).uiLanguage, undefined);
      assert.equal(JSON.parse(read(global)!).delegationMode, 'balanced');
      assert.equal((await left()).profiles.uiLanguage, 'fr');
    });
  });
});

describe('sidebar entry workspace resolution', () => {
  it('stays unbound when a roots-capable host reports no roots', async () => {
    await withServer({ hostRoot: () => null }, async ({ fx, snapshot, call }) => {
      const states = [fx.lastActive, fx.cwdProject].map((p) =>
        path.join(p, '.workstream', 'state.json')
      );
      const before = states.map(read);
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        const snap = await snapshot(name);
        assert.equal(snap.state.workspaceRoot, '', name);
        assert.equal(snap.workspaceBlockedReason, undefined, name);
      }
      await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
      assert.equal(fs.existsSync(path.join(fx.lastActive, '.workstream', 'worker-profiles.json')), false);
      assert.equal(fs.existsSync(path.join(fx.lastActive, '.workstream', 'profiles.json')), false);
      assert.deepEqual(states.map(read), before);

      // Model-side tools keep the active-context.json fallback.
      const res = await call({ name: 'create_task', arguments: { title: 'fallback' } });
      assert.notEqual(res.isError, true);
      assert.equal(fs.existsSync(path.join(fx.lastActive, '.workstream', 'tasks', 'TASK-1')), true);
    });
  });

  it('stays unbound without the roots capability until active-context.json names a project', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      const contextFile = path.join(fx.dataDir, 'active-context.json');
      const cwdState = path.join(fx.cwdProject, '.workstream', 'state.json');
      const before = read(cwdState);
      // open_workstream({}) never reads the stale active-context.json left by
      // a previous conversation: without host roots it always answers unbound.
      const unbound: Array<[string, () => void]> = [
        ['missing file', () => fs.rmSync(contextFile)],
        ['null root', () => writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: null })],
        [
          'deleted directory',
          () => writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: path.join(fx.dataDir, 'gone') }),
        ],
      ];
      for (const [label, arrange] of unbound) {
        arrange();
        for (const name of ['open_workstream', 'app_get_snapshot']) {
          const snap = await snapshot(name);
          assert.equal(snap.state.workspaceRoot, '', `${name} ${label}`);
          assert.equal(snap.workspaceBlockedReason, undefined, `${name} ${label}`);
        }
      }
      assert.equal(read(cwdState), before);

      // Even a fresh active-context.json does not re-open the panel project.
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });
      assert.equal((await snapshot('open_workstream')).state.workspaceRoot, '');
      assert.equal(read(cwdState), before);

      // Only app_get_snapshot with the timestamp gate self-heals the binding.
      const gate = new Date(Date.now() - 1000).toISOString();
      assert.equal(
        (await snapshot('app_get_snapshot', { acceptActiveContextAfter: gate })).state.workspaceRoot,
        fx.lastActive
      );
      assert.equal(read(cwdState), before);
    });
  });

  it('gates the active-context.json fallback on acceptActiveContextAfter', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });
      // A gate AFTER the context's updatedAt never binds (stale context from
      // a previous conversation).
      const futureGate = new Date(Date.now() + 60_000).toISOString();
      assert.equal(
        (await snapshot('app_get_snapshot', { acceptActiveContextAfter: futureGate })).state.workspaceRoot,
        ''
      );
      // A gate BEFORE the context's updatedAt binds (self-heal).
      const pastGate = new Date(Date.now() - 60_000).toISOString();
      const discovered = await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate });
      assert.equal(discovered.state.workspaceRoot, fx.lastActive);
      assert.equal(discovered.requiresProjectConfirmation, true);
      assert.equal((await snapshot('app_get_snapshot', { workspaceRoot: fx.lastActive })).requiresProjectConfirmation, undefined);
      const fresh = path.join(fx.home, 'new');
      fs.mkdirSync(fresh);
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fresh });
      const preview = await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate });
      assert.equal(preview.state.initialized, false);
      assert.equal(preview.requiresProjectConfirmation, true);
      const dir = path.join(fresh, '.workstream');
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(preview.state));
      await snapshot('app_update_worker_profile', { workspaceRoot: fresh, uiLanguage: 'ja' });
      assert.deepEqual(fs.readdirSync(dir), ['state.json']);
      // Invalid gate strings and invalid context timestamps never bind.
      for (const bad of ['not-a-date', '', '2026-13-99T99:99:99Z']) {
        assert.equal(
          (await snapshot('app_get_snapshot', { acceptActiveContextAfter: bad })).state.workspaceRoot,
          '',
          `gate ${bad}`
        );
      }
      fs.writeFileSync(
        path.join(fx.dataDir, 'active-context.json'),
        JSON.stringify({ workspaceRoot: fx.lastActive, conversationId: null, updatedAt: 'garbage' })
      );
      assert.equal(
        (await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate })).state.workspaceRoot,
        '',
        'garbage updatedAt'
      );
    });
  });

  it('a null-root context stays unbound even with a valid gate', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: null });
      const pastGate = new Date(Date.now() - 60_000).toISOString();
      assert.equal(
        (await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate })).state.workspaceRoot,
        ''
      );
    });
  });

  it('never falls back on a roots-capable host even with a gate', async () => {
    await withServer({ hostRoot: () => null }, async ({ fx, snapshot }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.lastActive });
      const pastGate = new Date(Date.now() - 60_000).toISOString();
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        assert.equal(
          (await snapshot(name, { acceptActiveContextAfter: pastGate })).state.workspaceRoot,
          '',
          name
        );
      }
    });
  });

  it('shows an uninitialized active-context project without creating .workstream', async () => {
    await withServer({}, async ({ fx, snapshot }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.dataDir });
      const pastGate = new Date(Date.now() - 1000).toISOString();
      const snap = await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate });
      assert.equal(snap.state.workspaceRoot, fx.dataDir);
      assert.equal(snap.state.initialized, false);
      assert.equal(fs.existsSync(path.join(fx.dataDir, '.workstream')), false);
    });
  });

  it('applies the guard to the sidebar active-context.json fallback', async () => {
    await withServer({}, async ({ fx, snapshot, call }) => {
      const pastGate = new Date(Date.now() - 1000).toISOString();
      for (const workspaceRoot of [fx.home, fx.tmpdir, path.parse(fx.home).root, '/tmp', '/var']) {
        writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot });
        const existed = fs.existsSync(path.join(workspaceRoot, '.workstream'));
        const snap = await snapshot('app_get_snapshot', { acceptActiveContextAfter: pastGate });
        assert.equal(snap.workspaceBlockedReason, 'non_project_dir', workspaceRoot);
        assert.equal(snap.state.workspaceRoot, '', workspaceRoot);
        // A non-project context never binds even through the gate.
        await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
        assert.equal(fs.existsSync(path.join(workspaceRoot, '.workstream')), existed, workspaceRoot);
      }
    });
  });

  it('offers known projects to an unbound panel, without non-project directories', async () => {
    await withServer({ hostRoot: () => null }, async ({ fx, snapshot }) => {
      new WorkstreamStore({ workspaceRoot: fx.home, pluginDataDir: fx.dataDir }).initializeProject();
      const known = (await snapshot('app_get_snapshot')).knownProjects?.map((p) => p.workspaceRoot);
      assert.deepEqual(known?.sort(), [fx.cwdProject, fx.lastActive]);
      // Picking one is an explicit workspaceRoot, which binds on any host.
      const picked = await snapshot('app_get_snapshot', { workspaceRoot: fx.cwdProject });
      assert.equal(picked.state.workspaceRoot, fx.cwdProject);
    });
  });

  it('binds the host root and an explicit workspaceRoot', async () => {
    await withServer({ hostRoot: (fx) => fx.cwdProject }, async ({ fx, snapshot }) => {
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        assert.equal((await snapshot(name)).state.workspaceRoot, fx.cwdProject, name);
        assert.equal(
          (await snapshot(name, { workspaceRoot: fx.lastActive })).state.workspaceRoot,
          fx.lastActive,
          name
        );
      }
    });
  });

  it('rejects non-project directories without writing to them', async () => {
    await withServer({}, async ({ fx, snapshot, call, stderr }) => {
      const dirs = [fx.home, fx.tmpdir, path.parse(fx.home).root, '/tmp', '/var'];
      const hadWorkstream = () => dirs.map((d) => fs.existsSync(path.join(d, '.workstream')));
      const before = hadWorkstream();
      const registry = () =>
        ['active-context.json', 'projects.json'].map((f) => read(path.join(fx.dataDir, f)));
      const registryBefore = registry();

      for (const workspaceRoot of dirs) {
        for (const name of ['open_workstream', 'app_get_snapshot', 'app_init_workstream']) {
          const snap = await snapshot(name, { workspaceRoot });
          assert.equal(snap.workspaceBlockedReason, 'non_project_dir', `${name} ${workspaceRoot}`);
          assert.equal(snap.state.workspaceRoot, '', `${name} ${workspaceRoot}`);
        }
        const res = await call({ name: 'create_task', arguments: { title: 'x', workspaceRoot } });
        assert.equal(res.isError, true, workspaceRoot);
        assert.match(JSON.stringify(res.content), /not a project folder/);
      }

      assert.deepEqual(hadWorkstream(), before);
      assert.deepEqual(registry(), registryBefore);
      assert.equal(stderr(), '');
    });
  });

  it('rejects a non-project host root on every path', async () => {
    await withServer({ hostRoot: (fx) => fx.home }, async ({ fx, snapshot, call }) => {
      for (const name of ['open_workstream', 'app_get_snapshot']) {
        assert.equal((await snapshot(name)).workspaceBlockedReason, 'non_project_dir', name);
      }
      const res = await call({ name: 'create_task', arguments: { title: 'x' } });
      assert.equal(res.isError, true);
      await call({ name: 'app_update_worker_profile', arguments: { uiLanguage: 'ja' } });
      assert.equal(fs.existsSync(path.join(fx.home, '.workstream')), false);
    });
  });

  it('prevents model-side cwd fallback after the first unbound tracker event', async () => {
    await withServer({}, async ({ fx, call }) => {
      fs.unlinkSync(path.join(fx.dataDir, 'active-context.json'));
      assert.ok(fs.existsSync(path.join(fx.cwdProject, '.workstream', 'state.json')));
      const output = execFileSync(process.execPath, [path.join(repoRoot, 'hooks/track-workspace.mjs')], {
        env: { ...process.env, WORKSTREAM_DATA_DIR: fx.dataDir },
        input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'unbound', workspacePaths: [] }),
        encoding: 'utf8',
      });
      assert.equal(output.trim(), '{}');
      const res = await call({ name: 'create_task', arguments: { title: 'must not reach cwd' } });
      assert.equal(res.isError, true);
      assert.match(JSON.stringify(res.content), /No workstream project resolved/);
      assert.equal(fs.existsSync(path.join(fx.cwdProject, '.workstream', 'tasks', 'TASK-1')), false);
    });
  });

  it('applies the guard to the model-side active-context.json fallback', async () => {
    await withServer({}, async ({ fx, call }) => {
      writeActiveWorkspaceContext(fx.dataDir, { workspaceRoot: fx.home });
      const res = await call({ name: 'create_task', arguments: { title: 'x' } });
      assert.equal(res.isError, true);
      assert.match(JSON.stringify(res.content), /not a project folder/);
      assert.equal(fs.existsSync(path.join(fx.home, '.workstream')), false);
    });
  });
});

describe('known project list on the connect card', () => {
  const projects = ['/work/alpha', '/work/beta'].map((workspaceRoot) => ({
    workspaceRoot,
    title: path.basename(workspaceRoot),
    lastOpenedAt: '',
    taskCount: 0,
    runningWorkerCount: 0,
  }));

  type Node = ReactElement<{ children?: unknown; onClick?: () => void }>;
  const clickables = (node: unknown): Node[] => {
    if (Array.isArray(node)) return node.flatMap(clickables);
    const el = node as Node | null;
    if (!el?.props) return [];
    return [...(el.props.onClick ? [el] : []), ...clickables(el.props.children)];
  };

  it('selects the workspaceRoot of the clicked project', () => {
    const picked: string[] = [];
    const props = { title: 'Known', projects, onSelect: (root: string) => picked.push(root) };
    for (const button of clickables(KnownProjectList(props))) button.props.onClick?.();
    assert.deepEqual(picked, ['/work/alpha', '/work/beta']);
    const html = renderToStaticMarkup(createElement(KnownProjectList, props));
    assert.match(html, /Known.*alpha.*\/work\/alpha.*beta.*\/work\/beta/);
  });

  it('renders nothing without known projects', () => {
    const props = { title: 'Known', projects: [], onSelect: () => {} };
    assert.equal(renderToStaticMarkup(createElement(KnownProjectList, props)), '');
  });
});

describe('settings project card disconnect', () => {
  const baseSnapshot = (): WorkstreamSnapshot =>
    ({
      state: {
        active: true,
        initialized: true,
        title: 'alpha',
        workspaceRoot: '/work/alpha',
        workstreamDir: '/work/alpha/.workstream',
        taskSource: 'native',
        githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
        createdAt: '',
        updatedAt: '',
      },
      tasks: [],
      waitingTaskIds: [],
      ledger: { progressEstimate: 0, current: '', history: [], updatedAt: '' },
      workers: [],
      handoffs: {},
      pendingQuestions: [],
      attentionItems: [],
      threads: [],
      sharedFiles: [],
      profiles: {
        defaultProfile: { provider: 'droid', model: 'm', reasoningEffort: 'high' },
        roleOverrides: {},
        autoNotifyOrchestrator: true,
        updatedAt: '',
      },
      detectedClis: [],
      knownProjects: [],
    }) as unknown as WorkstreamSnapshot;

  const noopAsync = async () => {};
  const baseProps = (snapshot: WorkstreamSnapshot) => ({
    snapshot,
    hostLocale: 'en',
    uiLanguage: 'auto' as const,
    onChangeLanguage: () => {},
    delegationMode: 'default' as const,
    onChangeDelegationMode: () => {},
    onSaveProfile: () => {},
    onTriggerGitHubSync: noopAsync,
    onRefreshClis: noopAsync,
    onInstallCli: () => {},
    onListGitHubProjects: async () => ({ owner: null, repo: null, projects: [] }),
    onBindGitHubProject: noopAsync,
    onUnbindGitHubProject: noopAsync,
  });

  it('keeps the language outside disabled project controls until initialized and confirmed', () => {
    for (const workspaceRoot of ['', '/work/a']) {
      for (const initialized of [false, true]) {
        const snap = baseSnapshot();
        snap.state = { ...snap.state, workspaceRoot, initialized };
        snap.requiresProjectConfirmation = initialized;
        const html = renderToStaticMarkup(createElement(SettingsTab, baseProps(snap) as never));
        assert.match(html, /Language \(global\).*<fieldset disabled="".*ws-mode-select.*ws-roles-toggle/s);
      }
    }
  });

  it('shows the disconnect button for a bound project and clicking it fires the handler', () => {
    let disconnected = 0;
    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        ...baseProps(baseSnapshot()),
        onDisconnectProject: () => {
          disconnected += 1;
        },
      } as never)
    );
    assert.match(html, /Disconnect/);
    assert.match(html, /\/work\/alpha/);
  });

  it('shows the known project list instead of disconnect when unbound', () => {
    const snap = {
      ...baseSnapshot(),
      state: { ...baseSnapshot().state, workspaceRoot: '', initialized: false },
      knownProjects: [
        {
          workspaceRoot: '/work/beta',
          title: 'beta',
          lastOpenedAt: '',
          taskCount: 0,
          runningWorkerCount: 0,
        },
      ],
    } as unknown as WorkstreamSnapshot;
    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        ...baseProps(snap),
        onDisconnectProject: () => {},
        onSelectKnownProject: () => {},
      } as never)
    );
    assert.doesNotMatch(html, /Disconnect/);
    assert.match(html, /\/work\/beta/);
  });
});
