import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider, translate } from '../../ui/i18n/index.js';
import type { HandoffRecord, TaskRecord, TranscriptRound, WorkerRunMeta, WorkstreamSnapshot } from '../../ui/types.js';
import { dumpDom, hasChrome } from './fixtures/chrome.js';

registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg')
      ? { format: 'module', source: `export default ${JSON.stringify(url.split('/').pop())}`, shortCircuit: true }
      : next(url, context),
});
const { SessionConversation } = await import('../../ui/components/AgentSessionTab.js');
const { getWaveState } = await import('../../ui/utils/agent-groups.js');
const { TasksTab, TaskLinkEntity, TaskLinkChip } = await import('../../ui/components/TasksTab.js');

const timestamp = '2026-12-28T12:00:00Z';
const task: TaskRecord = {
  id: 'TASK-74', title: 'Layout', notes: '', stage: null, status: 'in_progress', links: [], updatedAt: timestamp,
  githubIssue: { owner: 'demo', repo: 'demo', number: 151, url: 'https://example.invalid/issues/151' },
};
const worker: WorkerRunMeta = {
  taskId: task.id, workerId: 'a', title: task.title, role: 'implementation', provider: 'codex',
  model: 'model', reasoningEffort: 'high', status: 'completed', orchestratorNotified: false, createdAt: timestamp,
};
const noop = () => {};
const snapshot = (...workers: WorkerRunMeta[]): WorkstreamSnapshot => ({
  state: {
    active: true, title: 'Demo', workspaceRoot: '/demo', workstreamDir: '/demo/.workstream',
    initialized: true, taskSource: 'native', githubProject: { enabled: false, autoSyncOnTaskUpdate: false },
  },
  tasks: [task], workers, waitingTaskIds: [], handoffs: {}, pendingQuestions: [], attentionItems: [],
  threads: [], sharedFiles: [], detectedClis: [],
  ledger: { progressEstimate: 0, current: '', history: [], updatedAt: timestamp },
  profiles: { defaultProfile: worker, roleOverrides: {}, autoNotifyOrchestrator: true, updatedAt: timestamp },
});

it('shows the task number and date without the linked issue in collapsed list rows', () => {
  const html = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: snapshot(worker), onOpenAgentSession: noop, onOpenExternal: noop,
      onOpenFile: noop,
    }),
  }));
  assert.match(html, />TASK-74<\/span>/);
  assert.match(html, /class="ws-task-date">[^<]+/);
  assert.doesNotMatch(html, /#151/);
  assert.match(html, /<span class="ws-task-status" title="[^"]+"><svg/);
  assert.doesNotMatch(html, /ws-status-btn|ws-status-menu/);
});

it('renders all project tasks once including waiting, missing and unset groups', () => {
  const snap = snapshot(worker);
  snap.state.taskSource = 'github_project';
  const issue = task.githubIssue!;
  snap.state.githubProject = { enabled: true, autoSyncOnTaskUpdate: false, projectId: 'P', statusFieldId: 'F',
    owner: issue.owner, repo: issue.repo, statusColumns: [{ id: 'Q', name: 'QA' }] };
  snap.tasks = (['staging', 'gh:P:Q', 'gh:P:', 'gh:P:old', 'canceled'] as const)
    .map((status, i) => ({ ...task, status, id: i ? 'TASK-' + i : task.id, githubIssue: { ...issue, number: 200 + i } }));
  snap.waitingTaskIds = [task.id];
  const html = renderToStaticMarkup(createElement(TasksTab, {
    snapshot: snap, onOpenAgentSession: noop, onOpenExternal: noop, onOpenFile: noop,
  }));
  for (const t of snap.tasks) assert.equal(html.split(`>TASK-${t.githubIssue!.number}<`).length, 2);
  assert.match(html, />QA</);
  assert.match(html, />Unset</);
  assert.equal(getWaveState(snap).activeWorkers.length, 0);
  assert.equal(getWaveState(snap).visible, false);
});

it('applies controlled external status keys to embedded task rows', () => {
  const doneTask: TaskRecord = {
    ...task,
    id: 'TASK-75',
    title: 'Shipped',
    status: 'done',
    updatedAt: '2026-12-29T12:00:00Z',
    githubIssue: { ...task.githubIssue!, number: 152 },
  };
  const list = snapshot(worker);
  list.tasks = [task, doneTask];
  const doneOnly = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: list, onOpenAgentSession: noop, onOpenExternal: noop, onOpenFile: noop,
      controlledStatusKeys: ['done'],
      onControlledStatusesChange: noop,
    }),
  }));
  assert.match(doneOnly, /Shipped/);
  assert.doesNotMatch(doneOnly, />Layout</);
  assert.doesNotMatch(doneOnly, /TASK-74/);

  const all = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: list, onOpenAgentSession: noop, onOpenExternal: noop, onOpenFile: noop,
      controlledStatusKeys: [],
      onControlledStatusesChange: noop,
    }),
  }));
  assert.match(all, /Shipped/);
  assert.match(all, /Layout/);

  const withoutDone = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: list, onOpenAgentSession: noop, onOpenExternal: noop, onOpenFile: noop,
      controlledStatusKeys: [],
      controlledExcludedStatusKeys: ['done'],
      onControlledStatusesChange: noop,
    }),
  }));
  assert.match(withoutDone, /Layout/);
  assert.doesNotMatch(withoutDone, /Shipped/);
  assert.doesNotMatch(withoutDone, /TASK-75/);

  const cleared = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(TasksTab, {
      snapshot: list, onOpenAgentSession: noop, onOpenExternal: noop, onOpenFile: noop,
      controlledStatusKeys: [],
      controlledExcludedStatusKeys: [],
      onControlledStatusesChange: noop,
    }),
  }));
  assert.match(cleared, /Shipped/);
  assert.match(cleared, /Layout/);
});

it('批次显隐优先保留同任务未归档的运行或失败锚点', () => {
  const running = { ...worker, status: 'running' as const };
  const failed = { ...worker, status: 'failed' as const };
  assert.equal(getWaveState(snapshot()).visible, false);
  for (const status of ['pending', 'waiting', 'completed', 'interrupted'] as const) {
    assert.equal(getWaveState(snapshot({ ...worker, status })).visible, false);
  }
  assert.equal(getWaveState(snapshot({ ...running, archived: true })).visible, false);
  assert.equal(getWaveState(snapshot({ ...failed, orchestratorNotified: true })).visible, false);
  assert.equal(getWaveState(snapshot(failed)).visible, true);
  const newer = { ...worker, workerId: 'b', updatedAt: '2026-12-28T12:01:00Z' };
  assert.equal(getWaveState(snapshot(running, newer)).visible, true);
  const wave = getWaveState(snapshot(newer, failed, { ...running, workerId: 'c', taskId: 'TASK-75' }));
  assert.equal(wave.visible, true);
  assert.equal(wave.hasFailed, true);
  assert.deepEqual(wave.activeWorkers.map(w => w.workerId), ['a', 'c']);
});

it('网页侧栏在单任务和并行任务下显示共享的批次进度', async () => {
  const { MilestoneBar } = await import('../../ui/components/MilestoneBar.js');
  const running = { ...worker, status: 'running' as const };
  const past = { ...worker, workerId: 'b', taskId: 'TASK-75', finishedAt: timestamp };
  const resumed = { ...running, createdAt: '2026-12-01T00:00:00Z', turnStartedAt: '2026-12-29T00:00:00Z' };
  const review = { ...worker, workerId: 'review', role: 'review' as const, finishedAt: timestamp };
  for (const [workers, progress] of [
    [[running], '0/1'], [[running, past], '1/2'], [[resumed, past, review], '0/1'],
  ] as [WorkerRunMeta[], string][]) {
    const html = renderToStaticMarkup(createElement(I18nProvider, {
      rawLocale: 'zh-CN',
      children: createElement(MilestoneBar, {
        wave: getWaveState(snapshot(...workers)), taskLabel: (id: string) => id, onOpenAgentSession: noop,
      }),
    }));
    assert.ok(html.includes(progress));
  }
});

it('shows unexpected interruptions in the agent list and wave until reviewed', async () => {
  const { AgentsTab } = await import('../../ui/components/AgentsTab.js');
  const { workerStatusLabelKey } = await import('../../ui/utils/agent-groups.js');
  const lost = { ...worker, status: 'interrupted' as const, failureReason: 'process_exited_unexpectedly' };
  const snap = snapshot(lost);
  assert.deepEqual(countActiveAgents(snap), { waitingCount: 1, runningCount: 0 });
  assert.equal(getWaveState(snap).hasFailed, true);
  assert.equal(workerStatusLabelKey(lost.status), 'session.status.interrupted');
  const html = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(AgentsTab, {
      snapshot: snap, onOpenSession: noop, onInterrupt: noop, onNotifyOrchestrator: noop, onArchiveWorker: noop,
    }),
  }));
  assert.match(html, /意外中断/);
  lost.orchestratorNotified = true;
  assert.equal(getWaveState(snap).visible, false);
});

it('shares safe Markdown between both prompts and unfinished items', () => {
  const text = [
    '检查 `resumeWorker` **literal** <b> https://example.invalid',
    '``literal `nested` text``',
    '\\`literal\\` then `code`',
    'unclosed `',
    '```ts', '', '`fenced`', '```',
  ].join('\r\n');
  const handoff: HandoffRecord = {
    workerId: worker.workerId, taskId: task.id, timestamp, successState: 'partial', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Done', whatWasLeftUndone: text + '\n待验证 `ui/App.tsx`', salientSummary: 'Summary',
      verification: { commandsRun: [] }, discoveredIssues: [],
    },
  };
  const html = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(SessionConversation, {
      worker, handoff, onOpenFile: noop, onOpenExternal: noop, onJumpToTask: noop,
      rounds: (['orchestrator', 'user'] as const).map((kind, index) => ({
        index, prompt: { kind, text, ts: timestamp }, segments: [], producedFiles: [],
      })),
    }),
  }));
  assert.deepEqual([...html.matchAll(/<code class="ws-inline-code">([^<]+)<\/code>/g)].map(m => m[1]),
    ['resumeWorker', 'literal `nested` text', 'code', 'resumeWorker', 'literal `nested` text', 'code', 'resumeWorker', 'literal `nested` text', 'code', 'ui/App.tsx']);
  assert.equal(html.split('<strong>literal</strong> &lt;b&gt; <a href="https://example.invalid"').length - 1, 3);
  assert.ok(html.includes('<code class="ws-inline-code">literal `nested` text</code>'));
  assert.equal(html.split('<pre class="ws-pre"><code>\n`fenced`</code></pre>').length - 1, 3);
  for (const [, body] of html.matchAll(/<div class="ws-md">([\s\S]*?)<\/div>/g)) {
    assert.doesNotMatch(body, /<b>|<script|<img|\*\*/);
  }
});

function renderPrompt(text: string, kind: 'user' | 'orchestrator' = 'user', host?: TranscriptRound['prompt']['host']) {
  return renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'zh-CN',
    children: createElement(SessionConversation, {
      worker, handoff: null, onOpenFile: noop, onOpenExternal: noop, onJumpToTask: noop,
      rounds: [{ index: 1, prompt: { kind, text, host }, segments: [], producedFiles: [] }],
    }),
  }));
}

it('shows the sending host’s icon and name, with Antigravity for legacy and unknown hosts', () => {
  for (const host of ['claude-code', 'antigravity', 'codex', undefined, 'other'] as const) {
    const html = renderPrompt('Review', 'orchestrator', host as TranscriptRound['prompt']['host']);
    const header = html.split('class="ws-msg ws-msg-orchestrator"')[1].split('class="ws-msg-body')[0];
    const [name, icon] = host === 'codex' ? ['Codex Desktop', 'codex.svg']
      : host === 'claude-code' ? ['Claude Code', 'claude.svg'] : ['Antigravity', 'antigravity.svg'];
    assert.ok(header.includes(`aria-label="${name}"`) && header.includes(`title="${name}"`));
    assert.ok(header.includes(`<img src="${icon}"`));
    assert.match(header, /width:14px;height:14px/);
  }
  const user = renderPrompt('Hello').split('class="ws-msg ws-msg-user"')[1].split('class="ws-msg-body')[0];
  assert.match(user, /<svg/);
  assert.doesNotMatch(user, /<img|Claude Code|Antigravity/);
});

it('only applies backslash escapes outside single-backtick code', () => {
  const code = (value: string) => '<code class="ws-inline-code">' + value + '</code>';
  const odd = '\\'.repeat(3);
  const cases = [
    ['保留 \\`TASK-74\\` 后执行 `./run.sh`，再执行 `pnpm test`。',
      '保留 \\`TASK-74\\` 后执行 ' + code('./run.sh') + '，再执行 ' + code('pnpm test') + '。'],
    ['保留 \\`ui/App.tsx\\`后执行`./run.sh`，再执行`pnpm test`。',
      '保留 \\`ui/App.tsx\\`后执行' + code('./run.sh') + '，再执行' + code('pnpm test') + '。'],
    ['保留 \\`原文\\`后执行`./run.sh`，再执行`pnpm test`。',
      '保留 \\`原文\\`后执行' + code('./run.sh') + '，再执行' + code('pnpm test') + '。'],
    ['在\\`后输入`，`。', '在\\`后输入' + code('，') + '。'],
    ['用 \\` 表示反引号，执行 `pnpm test`。', '用 \\` 表示反引号，执行 ' + code('pnpm test') + '。'],
    ['用\\`表示反引号后执行`./run.sh` 和 `未闭合',
      '用\\`表示反引号后执行' + code('./run.sh') + ' 和 `未闭合'],
    [odd + '`字面' + odd + '`紧接`./run.sh` 和 `未闭合',
      odd + '`字面' + odd + '`紧接' + code('./run.sh') + ' 和 `未闭合'],
    ['偶数个反斜杠 \\\\`code`', '偶数个反斜杠 \\\\' + code('code')],
    ['路径 `C:\\dir\\` 后接 `ok`', '路径 ' + code('C:\\dir\\') + ' 后接 ' + code('ok')],
    ['路径 `C:\\\\dir\\\\` 后接 `ok`', '路径 ' + code('C:\\\\dir\\\\') + ' 后接 ' + code('ok')],
  ];
  for (const [text, expected] of cases) {
    assert.equal(renderPrompt(text).match(/<p class="ws-md-p">(.*?)<\/p>/)?.[1], expected, text);
  }
});

it('uses matching GFM backtick runs and preserves literal ticks inside code', () => {
  const text = [
    '*原样* ``多重 `标记` 示例`` 和 `ok`',
    '```literal``` 后接 `next`',
    '`a``b` 和 ``',
  ].join('\n');
  const expected = [
    '<em>原样</em> <code class="ws-inline-code">多重 `标记` 示例</code> 和 <code class="ws-inline-code">ok</code>',
    '<code class="ws-inline-code">literal</code> 后接 <code class="ws-inline-code">next</code>',
    '<code class="ws-inline-code">a``b</code> 和 ``',
  ].join('<br/>');
  assert.ok(renderPrompt(text).includes('<p class="ws-md-p">' + expected + '</p>'));
  assert.ok(renderPrompt('`跨\n行`').includes('<code class="ws-inline-code">跨 行</code>'));
});

const { TabBar } = await import('../../ui/components/TabBar.js');
const { computeAgentGroups, countActiveAgents } = await import('../../ui/utils/agent-groups.js');

it('renders the combined agents badge, accessible breakdown and separate Inbox count', () => {
  const running = { ...worker, workerId: 'b', status: 'running' as const };
  const pending = { ...worker, workerId: 'c', status: 'pending' as const };
  const snap = snapshot(worker, running, pending);
  function check(waitingCount: number, runningCount: number, badge?: string) {
    const counts = countActiveAgents(snap);
    assert.deepEqual(counts, { waitingCount, runningCount });
    const html = renderToStaticMarkup(createElement(I18nProvider, {
      rawLocale: 'zh-CN',
      children: createElement(TabBar, {
        tabs: [{ kind: 'builtin', id: 'agents', title: '' }, { kind: 'builtin', id: 'inbox', title: '' }],
        activeTabId: 'agents', ...counts, inboxCount: 5, onSelect: noop, onOpenBuiltin: noop, onCloseTab: noop,
      }),
    }));
    const label = `智能体 · 等待你处理 ${waitingCount} · 运行中 ${runningCount}`;
    assert.ok(html.includes(`aria-label="${label}"`) && html.includes(`title="${label}"`));
    assert.deepEqual(Array.from(html.matchAll(/ws-badge (\w+)">(\d+)/g), m => m[1] + ' ' + m[2]),
      badge ? [badge, 'warn 5'] : ['warn 5']);
  }
  check(1, 2, 'warn 3');
  snap.workers[0] = { ...worker, orchestratorNotified: true };
  check(0, 2, 'ok 2');
  snap.pendingQuestions = ['q1', 'q2'].map(id => ({
    id, owner: 'o', taskId: task.id, status: 'pending', questions: [], createdAt: timestamp,
  }));
  check(3, 0, 'warn 3');
  snap.pendingQuestions.forEach(q => { q.status = 'answered'; });
  check(0, 2, 'ok 2');
  snap.workers = [{ ...worker, status: 'failed' }, { ...running, archived: true }];
  check(1, 0, 'warn 1');
  snap.workers = [{ ...worker, archived: true }, { ...worker, status: 'interrupted' }];
  check(0, 0);
});

it('keeps agent groups exclusive with terminal tasks, explicit archive preferences and filters', () => {
  const statuses = ['done', 'canceled', 'staging', 'in_review', 'gh:P:QA', 'done'];
  const idle = statuses.map((_, i) => ({
    ...worker, taskId: String(i), workerId: String(i), orchestratorNotified: true, archived: i === 5 ? false : undefined,
  }));
  const snap = snapshot(...idle, { ...worker, status: 'waiting' },
    { ...worker, workerId: 'b', status: 'running' }, { ...worker, workerId: 'c', taskId: '0', status: 'pending' },
    { ...worker, workerId: 'd', taskId: '0', status: 'failed' }, { ...worker, workerId: 'e', archived: true });
  snap.waitingTaskIds = [task.id]; // One waiting worker must not mark its sibling waiting.
  assert.deepEqual(countActiveAgents(snap), { waitingCount: 2, runningCount: 2 });
  const map = new Map(statuses.map((status, i) => [String(i), status]));
  const grouped = (workers: WorkerRunMeta[], window: 'all' | '1h') =>
    computeAgentGroups(workers, map, new Set(), window, window).groups.map(g => [g.key, g.items.map(w => w.workerId)]);
  assert.deepEqual(grouped(snap.workers, 'all'), [
    ['waiting', ['a', 'd']], ['running', ['b', 'c']], ['idle', ['2', '3', '4', '5']], ['archived', ['0', '1', 'e']],
  ]);
  assert.deepEqual(grouped(snap.workers.slice(idle.length, -2), '1h'), [['waiting', ['a']], ['running', ['b', 'c']]]);
  assert.deepEqual(countActiveAgents(snap), { waitingCount: 2, runningCount: 2 });
});

if (hasChrome) it('opens canonical plans and retries only undelivered Inbox messages within their source', async t => {
  const { build } = await import('vite');
  const { default: fs } = await import('node:fs');
  const { default: path } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'ws-inbox-ui-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const snap = snapshot();
  snap.host = 'antigravity';
  snap.state.initialized = true;
  snap.state.orchestratorHost = 'claude-code';
  snap.state.taskSource = 'github_project';
  snap.state.githubProject = { enabled: true, owner: 'org', repo: 'one', autoSyncOnTaskUpdate: false };
  snap.tasks = [{ ...task, githubIssue: { ...task.githubIssue!, owner: 'org', repo: 'one' }, planPath: '/canonical/plan.md' },
    { ...task, id: 'TASK-2', links: [{ document: { path: 'other.md' } }] }];
  const bridge = `
    export const applyDocumentTheme = () => {}, applyHostStyleVariables = () => {};
    export class App {
      async connect() { window.bridge = this; window.dispatchEvent(new Event('ready')); }
      getHostContext() { return { locale: 'en' }; }
      getHostCapabilities() { return { message: {} }; }
      request({ params }) { window.opened = params.uri; }
      sendMessage({ content }) { return window.send(content[0].text); }
      callServerTool({ name }) {
        if (name === 'app_answer_question' || name === 'app_merge_and_verify') {
          window.writes.push(name);
          window.snap.pendingQuestions = [];
          return { structuredContent: { ok: true, needsPluginReload: true } };
        }
        return { structuredContent: structuredClone(window.snap) };
      }
    }`;
  const probe = `
    import '../../ui/main';
    const snap = window.snap = ${JSON.stringify(snap)};
    const writes = window.writes = [], messages = [];
    const tick = () => new Promise(resolve => setTimeout(resolve, 60));
    const check = (ok, name) => { if (!ok) throw Error(name + ' ' + document.body.innerText.slice(-180)); };
    const click = async (selector, index = 0) => {
      const el = document.querySelectorAll(selector)[index];
      check(el, selector);
      el.click();
      await tick();
    };
    const show = async () => {
      window.bridge.ontoolresult({ structuredContent: structuredClone(snap) });
      await tick();
    };
    const submit = async (id, merge = false) => {
      snap.pendingQuestions = [{ id, taskId: snap.tasks[0].id, owner: 'orchestrator', status: 'pending', questions: [{
        header: 'Scope', question: merge ? 'Merge PR #7?' : 'Size?', context: 'https://github.com/org/one/pull/7',
        options: [merge ? 'Merge' : 'Small'],
      }] }];
      await show();
      await click('.ws-decision-confirm');
    };
    const resend = '.ws-inbox-batch-bar-send';
    async function run() {
      await show();
      check(document.querySelector('.ws-take-over img') && document.body.innerText.includes('Claude Code'), 'holder');
      await click('.ws-plus-wrap button');
      await click('[data-view="files"]');
      await click('.ws-file-card button');
      check(window.opened === 'file:///canonical/plan.md', 'canonical');
      await click('.ws-file-card button', 1);
      check(window.opened === 'file:///demo/.workstream/tasks/TASK-2/plan.md', 'fallback');
      await click('.ws-dtab', 2);
      window.send = text => { messages.push(text); throw Error('offline'); };
      await submit('ordinary');
      check(messages[0]?.includes('TASK-151'), 'missing Issue label');
      snap.tasks[0].id = 'TASK-151';
      await show();
      check(messages.length === 1 && document.body.innerText.includes('Failed to send message'), 'silent or repeated send');
      check(!document.body.innerText.includes('Decision sent') && document.querySelector(resend), 'false success');
      window.send = text => { messages.push(text); return {}; };
      await click(resend);
      check(messages.length === 2 && writes.length === 1, 'replayed answer');
      check(messages[0] === messages[1], 'retry changed after renumbering: ' + messages.join(' vs '));
      check(!document.querySelector(resend) && document.body.innerText.includes('Decision sent'), 'missing success');
      window.send = text => { messages.push(text); return { isError: true }; };
      await submit('merge', true);
      await show();
      check(messages.length === 3 && messages[2].includes('reload plugin'), 'merge notice lost');
      window.send = text => { messages.push(text); return {}; };
      await click(resend);
      check(messages[3] === messages[2] && writes.join() === 'app_answer_question,app_merge_and_verify', 'replayed merge');
      let reject;
      window.send = () => new Promise((_, fail) => { reject = fail; });
      await submit('late');
      snap.state.taskSource = 'native';
      await show();
      reject(Error('late'));
      await tick();
      check(!document.querySelector(resend), 'stale retry after source change');
      window.send = () => { throw Error('offline'); };
      await submit('rebind');
      check(document.querySelector(resend), 'missing retry');
      snap.state.githubProject.repo = 'two';
      await show();
      check(!document.querySelector(resend), 'stale retry after repository change');
      await submit('other-project');
      check(document.querySelector(resend), 'missing retry after repository change');
      snap.state.workspaceRoot = '/another';
      await show();
      await click('.ws-dtab', 2);
      check(!document.querySelector(resend), 'stale retry after project change');
      return 'PASS';
    }
    window.addEventListener('ready', () => run().catch(String).then(result => document.body.textContent = result));
  `;
  const entry = path.resolve(import.meta.dirname, 'inbox-probe.tsx');
  const output = await build({
    configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'inbox-probe', enforce: 'pre',
      resolveId: id => id === entry || id === '@modelcontextprotocol/ext-apps' ? id : null,
      load: id => id === entry ? probe : id === '@modelcontextprotocol/ext-apps' ? bridge : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'InboxProbe' } },
  });
  assert.ok(Array.isArray(output));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="probe.js"></script>');
  const html = dumpDom(page, 30000, '--virtual-time-budget=5000');
  assert.match(html.slice(0, 500), /<body>PASS<\/body>/);
});

if (hasChrome) it('isolates workstream inbox and session state and drops stale switcher responses in the shared UI', async t => {
  const { build } = await import('vite');
  const { default: fs } = await import('node:fs');
  const { default: path } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'ws-workstream-ui-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const stream = (id: string, name: string, active: boolean) => ({
    id, name, active, createdAt: '', updatedAt: '', incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 0,
  });
  const base = snapshot();
  const pending = (id: string) => ({
    id, taskId: 'TASK-1', owner: 'orchestrator', status: 'pending',
    questions: [{ header: 'Scope', question: `Size ${id}?`, context: 'Because', options: ['Small', 'Large'] }],
  });
  const snapA = {
    ...base,
    workstream: { id: 'ws_a', name: 'Alpha' },
    workstreams: [stream('ws_a', 'Alpha', true), stream('ws_b', 'Beta', false)],
    tasks: [{ ...task, id: 'TASK-1', title: 'Alpha task' }],
    workers: [{ ...worker, workerId: 'w1', taskId: 'TASK-1', title: 'Run A' }],
    pendingQuestions: [pending('q1'), pending('q2')],
  };
  const snapB = {
    ...base,
    workstream: { id: 'ws_b', name: 'Beta' },
    workstreams: [stream('ws_a', 'Alpha', false), stream('ws_b', 'Beta', true)],
    tasks: [{ ...task, id: 'TASK-1', title: 'Beta task' }],
    workers: [],
    pendingQuestions: [],
  };
  const snapOther = {
    ...base,
    state: { ...base.state, workspaceRoot: '/other', title: 'Other', workstreamDir: '/other/.workstream' },
    workstream: { id: 'ws_other', name: 'Other stream' },
    workstreams: [stream('ws_other', 'Other stream', true)],
    tasks: [{ ...task, id: 'TASK-1', title: 'Other task' }],
    workers: [],
    pendingQuestions: [],
  };
  const bridge = `
    export const applyDocumentTheme = () => {}, applyHostStyleVariables = () => {};
    export class App {
      async connect() { window.bridge = this; window.dispatchEvent(new Event('ready')); }
      getHostContext() { return { locale: 'en' }; }
      getHostCapabilities() { return { message: {} }; }
      request() {}
      sendMessage({ content }) { return window.send(content[0].text); }
      callServerTool({ name, arguments: args }) {
        if (name === 'app_answer_question') {
          window.answerCalls.push(args);
          if (window.answerGate) return window.answerGate();
          return { structuredContent: { ok: true } };
        }
        if (name === 'app_switch_workstream') {
          window.switchCalls.push(args);
          if (window.switchBusy) {
            return { isError: true, content: [{ type: 'text', text: 'Cannot switch workstreams while "Alpha" has running or pending workers: wrk_1' }] };
          }
          if (window.switchGate) return window.switchGate();
          const next = args.workstreamId === 'ws_b' ? window.snapB : window.snapA;
          window.live = structuredClone(next);
          return { structuredContent: structuredClone(next) };
        }
        if (name === 'app_create_workstream') {
          window.createCalls.push(args);
          if (window.createGate) return window.createGate();
          const next = structuredClone(window.live);
          const id = 'ws_' + String(args.name).toLowerCase();
          next.workstream = { id, name: args.name, ...(args.description ? { description: args.description } : {}) };
          next.workstreams = [...(next.workstreams ?? []).map(stream => ({ ...stream, active: false })),
            { id, name: args.name, active: true, createdAt: '', updatedAt: '', incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0 }];
          window.live = structuredClone(next);
          return { structuredContent: structuredClone(next) };
        }
        if (name === 'app_get_snapshot') return { structuredContent: structuredClone(window.live) };
        return { structuredContent: {} };
      }
    }`;
  const probe = `
    import '../../ui/main';
    const snapA = window.snapA = ${JSON.stringify(snapA)};
    const snapB = window.snapB = ${JSON.stringify(snapB)};
    const snapOther = window.snapOther = ${JSON.stringify(snapOther)};
    window.live = structuredClone(snapA);
    window.sent = [], window.answerCalls = [], window.switchCalls = [], window.createCalls = [];
    window.send = text => { window.sent.push(text); return {}; };
    const tick = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
    const check = (ok, name) => { if (!ok) throw Error(name + ' ' + document.body.innerText.slice(-220)); };
    const click = async (selector, index = 0) => {
      const el = document.querySelectorAll(selector)[index];
      check(el, selector);
      el.click();
      await tick();
    };
    const show = async (snap) => {
      window.live = structuredClone(snap);
      window.bridge.ontoolresult({ structuredContent: structuredClone(snap) });
      await tick(120);
    };
    const openMenu = async () => {
      if (!document.querySelector('.ws-popover')) await click('.ws-plus-wrap > button');
    };
    const closeMenu = async () => {
      if (document.querySelector('.ws-popover')) await click('.ws-plus-wrap > button');
    };
    const menuActiveId = () =>
      document.querySelector('.ws-popover [data-workstream-id][data-active="true"]')?.getAttribute('data-workstream-id');
    const activeWorkstream = async () => {
      await openMenu();
      const id = menuActiveId();
      await closeMenu();
      return id;
    };
    const switchWorkstream = async (id) => {
      await openMenu();
      const item = document.querySelector('.ws-popover [data-workstream-id="' + id + '"]');
      check(item, 'missing workstream item ' + id);
      item.click();
      await tick(120);
      await closeMenu();
    };
    const escape = async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await tick();
    };
    const setValue = (el, value) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    async function run() {
      await show(snapA);
      check(!document.querySelector('.ws-workstream-switcher') && !document.querySelector('.ws-workstream-select'),
        'top workstream bar still rendered');
      check(await activeWorkstream() === 'ws_a', 'alpha current');
      await click('.ws-agent-pill-mini');
      check(document.querySelector('.ws-dtab.active')?.textContent.includes('Run A'), 'session tab opened');
      check(document.querySelectorAll('.ws-dtab-close').length === 1, 'session tab missing close');
      await click('.ws-dtab', 2);
      await click('.ws-decision-confirm');
      check(document.querySelector('.ws-inbox-batch-bar'), 'answer was not buffered');
      check(window.sent.length === 0, 'buffered answer sent early');
      await switchWorkstream('ws_b');
      check(window.sent.length === 0, 'old workstream answer auto-sent into empty workstream');
      check(!document.querySelector('.ws-inbox-batch-bar'), 'old batch bar remained');
      check(!document.querySelector('.ws-dtab-close'), 'old worker session tab remained');
      check(!document.body.innerText.includes('Run A'), 'old worker title remained');
      check(await activeWorkstream() === 'ws_b', 'beta not selected');
      await click('.ws-dtab', 0);
      check(document.body.innerText.includes('Beta task'), 'empty workstream not shown');

      await switchWorkstream('ws_a');
      check(await activeWorkstream() === 'ws_a', 'back to alpha');
      await click('.ws-dtab', 2);
      window.answerGate = () => new Promise(resolve => { window.resolveAnswer = resolve; });
      await click('.ws-decision-confirm');
      check(window.resolveAnswer, 'in-flight answer not sent');
      await switchWorkstream('ws_b');
      window.resolveAnswer({ structuredContent: { ok: true } });
      window.answerGate = null;
      await tick(120);
      check(window.sent.length === 0, 'stale answer flushed after workstream switch');
      check(!document.querySelector('.ws-inbox-batch-bar'), 'stale answer reappeared');

      window.switchBusy = true;
      const callsBeforeBusy = window.switchCalls.length;
      await openMenu();
      document.querySelector('.ws-popover [data-workstream-id="ws_a"]').click();
      await tick(120);
      check(window.switchCalls.length === callsBeforeBusy + 1 &&
        window.switchCalls.at(-1).workstreamId === 'ws_a', 'busy switch call');
      check(document.querySelector('.ws-workstream-error')?.textContent.includes('running or pending workers'),
        'busy error banner missing');
      check(!document.querySelector('.ws-popover'), 'menu remained open on busy error');
      await click('[data-action="dismiss-workstream-error"]');
      check(!document.querySelector('.ws-workstream-error'), 'busy banner not dismissible');
      window.switchBusy = false;
      check(await activeWorkstream() === 'ws_b', 'busy switch changed active workstream');

      window.switchGate = () => new Promise(resolve => { window.resolveSwitch = resolve; });
      await openMenu();
      const alphaItem = document.querySelector('.ws-popover [data-workstream-id="ws_a"]');
      check(alphaItem, 'missing alpha menu item');
      alphaItem.click();
      await tick();
      check(window.resolveSwitch, 'pending switch response missing');
      check(alphaItem.disabled && document.querySelector('.ws-popover [data-workstream-id="ws_b"]').disabled,
        'workstream items not disabled while switching');
      const callsDuringSwitch = window.switchCalls.length;
      alphaItem.click();
      await tick();
      check(window.switchCalls.length === callsDuringSwitch, 'repeat switch click was not blocked');
      await show(snapOther);
      check(document.body.innerText.includes('Other task'), 'new workspace not shown');
      window.resolveSwitch({ structuredContent: structuredClone(snapA) });
      window.switchGate = null;
      await tick(120);
      check(document.body.innerText.includes('Other task') && !document.body.innerText.includes('Alpha task'),
        'stale switch response overwrote new workspace');
      await closeMenu();
      check(await activeWorkstream() === 'ws_other', 'stale switch response changed active workstream');
      await openMenu();
      check(document.querySelector('.ws-popover [data-workstream-id="ws_other"]')?.textContent.includes('Other stream'),
        'other stream label');
      await closeMenu();

      await openMenu();
      await click('[data-action="new-workstream"]');
      check(!document.querySelector('.ws-popover'), 'menu remained open for new workstream');
      check(document.querySelector('.ws-workstream-dialog'), 'create dialog missing');
      const modal = document.querySelector('.ws-workstream-dialog');
      check(modal instanceof HTMLDialogElement && modal.open && modal.matches(':modal'),
        'create dialog is not a native modal dialog');
      await escape();
      check(!document.querySelector('.ws-workstream-dialog'), 'Esc did not close create dialog');
      check(document.activeElement === document.querySelector('.ws-plus-wrap > button'),
        'Esc did not restore focus to plus button');

      window.createGate = () => new Promise(resolve => { window.resolveCreate = resolve; });
      await openMenu();
      await click('[data-action="new-workstream"]');
      setValue(document.querySelector('#ws-workstream-name'), 'Gamma');
      await tick();
      await click('.ws-workstream-dialog-actions .primary');
      check(window.resolveCreate, 'pending create response missing');
      await show(snapA);
      check(!document.querySelector('.ws-workstream-dialog'), 'create dialog remained after workspace change');
      window.resolveCreate({ structuredContent: structuredClone({ ...snapOther,
        workstream: { id: 'ws_gamma', name: 'Gamma' },
        workstreams: [...snapOther.workstreams, { ...${JSON.stringify(stream('ws_gamma', 'Gamma', true))}, active: false }],
      }) });
      window.createGate = null;
      await tick(120);
      check(await activeWorkstream() === 'ws_a', 'stale create response changed workspace');
      check(!document.body.innerText.includes('Gamma'), 'stale create response applied');

      await openMenu();
      await click('[data-action="new-workstream"]');
      setValue(document.querySelector('#ws-workstream-name'), 'Gamma');
      await tick();
      document.querySelector('#ws-workstream-name').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await tick(120);
      check(window.createCalls.at(-1)?.name === 'Gamma' && window.createCalls.at(-1)?.workspaceRoot === '/demo',
        'Enter did not submit workstream create');
      check(!document.querySelector('.ws-workstream-dialog'), 'create dialog stayed open after Enter submit');
      check(await activeWorkstream() === 'ws_gamma', 'created workstream not active');
      check(document.querySelector('.ws-toast')?.textContent.includes('Gamma'), 'created notice missing');

      await show({ ...snapA, state: { ...snapA.state, initialized: false } });
      await openMenu();
      check(!document.querySelector('.ws-popover [data-workstream-id]') &&
        !document.querySelector('.ws-popover [data-action="new-workstream"]'),
        'workstream group visible before initialization');
      check(document.querySelector('.ws-popover [data-view="prs"]'), 'view menu hidden before initialization');
      await closeMenu();
      await show({ ...snapA, requiresProjectConfirmation: true });
      await openMenu();
      check(!document.querySelector('.ws-popover [data-workstream-id]') &&
        !document.querySelector('.ws-popover [data-action="new-workstream"]'),
        'workstream group visible for confirmation');
      await closeMenu();
      await show(snapA);
      await openMenu();
      check(document.querySelector('.ws-popover [data-workstream-id="ws_a"]'),
        'workstream group hidden after initialization');
      await closeMenu();

      // Regression: modal create dialog over a pending inbox question must trap focus and never answer it.
      await click('.ws-dtab', 2);
      check(document.querySelector('.ws-decision-confirm'), 'pending decision card missing');
      await openMenu();
      await click('[data-action="new-workstream"]');
      const trapModal = document.querySelector('.ws-workstream-dialog');
      check(trapModal instanceof HTMLDialogElement && trapModal.open && trapModal.matches(':modal'),
        'create dialog is not modal over pending inbox');
      const trapInput = document.querySelector('#ws-workstream-name');
      check(document.activeElement === trapInput, 'create dialog did not focus name input');
      setValue(trapInput, 'FocusTrap');
      await tick();
      const answersBefore = window.answerCalls.length;
      trapInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      trapInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
      await tick();
      const backgroundConfirm = document.querySelector('.ws-decision-confirm');
      backgroundConfirm.focus();
      check(document.activeElement !== backgroundConfirm, 'background decision received focus while create dialog open');
      check(trapModal.contains(document.activeElement), 'focus escaped create dialog');
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await tick(120);
      check(window.answerCalls.length === answersBefore,
        'background inbox received app_answer_question while create dialog open');
      check(window.createCalls.at(-1)?.name === 'FocusTrap', 'Enter did not submit create dialog');
      check(!document.querySelector('.ws-workstream-dialog'), 'create dialog stayed open after Enter submit');
      check(document.activeElement === document.querySelector('.ws-plus-wrap > button'),
        'submit did not restore focus to plus button');
      return 'PASS';
    }
    window.addEventListener('ready', () => run().catch(String).then(result => document.body.textContent = result));
  `;
  const entry = path.resolve(import.meta.dirname, 'workstream-probe.tsx');
  const output = await build({
    configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'workstream-probe', enforce: 'pre',
      resolveId: id => id === entry || id === '@modelcontextprotocol/ext-apps' ? id : null,
      load: id => id === entry ? probe : id === '@modelcontextprotocol/ext-apps' ? bridge : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'WorkstreamProbe' } },
  });
  assert.ok(Array.isArray(output));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="probe.js"></script>');
  const html = dumpDom(page, 30000, '--virtual-time-budget=12000');
  assert.match(html.slice(0, 500), /<body>PASS<\/body>/);
});

it('keeps the workstream switcher out of the top bar and maps server errors', async () => {
  const { describeWorkstreamError, WorkstreamCreateDialog, WorkstreamErrorBanner } =
    await import('../../ui/components/WorkstreamSwitcher.js');
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
  assert.equal(
    describeWorkstreamError('Cannot switch workstreams while "Alpha" has running or pending workers: wrk_1', t),
    translate('en', 'workstream.busy')
  );
  assert.equal(
    describeWorkstreamError('A workstream named "Beta" already exists in this workspace (ws_b).', t),
    translate('en', 'workstream.error.duplicate', { name: 'Beta' })
  );
  assert.equal(describeWorkstreamError('Workstream name must not be empty.', t), translate('en', 'workstream.error.empty'));
  assert.ok(describeWorkstreamError('transport offline', t).includes('transport offline'));

  const renderTab = (props: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(I18nProvider, {
      rawLocale: 'en',
      children: createElement(TabBar, {
        tabs: [{ kind: 'builtin', id: 'tasks', title: '' }],
        activeTabId: 'tasks', runningCount: 0, waitingCount: 0, inboxCount: 0,
        onSelect: noop, onOpenBuiltin: noop, onCloseTab: noop,
        workstreams: [
          { id: 'ws_a', name: 'Alpha', active: true },
          { id: 'ws_b', name: 'Beta', active: false },
        ],
        activeWorkstreamId: 'ws_a', onSwitchWorkstream: noop, onCreateWorkstream: noop,
        ...props,
      }),
    }));
  const topbar = renderTab();
  assert.ok(topbar.includes('class="ws-topbar"'));
  assert.ok(!topbar.includes('ws-workstream-switcher') && !topbar.includes('ws-workstream-select'));
  assert.ok(!renderTab({ embedded: true }).includes('ws-workstream-switcher'));

  const dialog = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'en',
    children: createElement(WorkstreamCreateDialog, {
      submitting: false,
      error: 'Could not update workstreams: disk full',
      onSubmit: noop,
      onCancel: noop,
      onDismissError: noop,
    }),
  }));
  assert.ok(dialog.includes('<dialog') && dialog.includes('class="ws-workstream-dialog"') &&
    dialog.includes('role="dialog"'));
  assert.ok(dialog.includes('id="ws-workstream-name"') && dialog.includes('data-action="dismiss-workstream-error"'));
  assert.ok(dialog.includes('Could not update workstreams: disk full'));

  const banner = renderToStaticMarkup(createElement(I18nProvider, {
    rawLocale: 'en',
    children: createElement(WorkstreamErrorBanner, { message: translate('en', 'workstream.busy'), onDismiss: noop }),
  }));
  assert.ok(banner.includes('ws-workstream-error-banner') && banner.includes('data-action="dismiss-workstream-error"'));
  assert.ok(banner.includes(translate('en', 'workstream.busy')));
});

it('shows compact single-repo links and repo badges for cross-repo links', async () => {
  const { resolveTaskLinkRefs, isMultiRepoContext } = await import('../../ui/utils/cross-repo-links.js');
  const linked: TaskRecord = {
    ...task,
    githubIssue: { owner: 'acme', repo: 'web', number: 34, url: 'https://github.com/acme/web/issues/34' },
    links: [
      { issue: { owner: 'acme', repo: 'web', number: 34, url: 'https://github.com/acme/web/issues/34' } },
      { pr_url: 'https://github.com/acme/web/pull/12' },
      { pr_url: 'https://github.com/acme/api/pull/9' },
    ],
  };
  const refs = resolveTaskLinkRefs(linked);
  assert.equal(refs.length, 3);
  assert.deepEqual(refs.map(ref => ref.fullLabel), ['acme/web#34', 'acme/web#12', 'acme/api#9']);
  assert.equal(isMultiRepoContext(undefined, refs.slice(0, 2)), false);
  assert.equal(isMultiRepoContext(undefined, refs), true);

  const renderRefs = (multiRepo: boolean, chip = false) =>
    renderToStaticMarkup(createElement('div', null, refs.map(link => createElement(chip ? TaskLinkChip : TaskLinkEntity, {
      key: link.key, link, multiRepo, onOpenExternal: noop,
    }))));

  for (const chip of [false, true]) {
    const compact = renderRefs(false, chip);
    assert.ok(compact.includes('PR #12') && compact.includes('Issue #34'));
    assert.ok(!compact.includes('ws-repo-badge'));
    const expanded = renderRefs(true, chip);
    assert.ok(expanded.includes('ws-repo-badge'));
    assert.ok(expanded.includes('>acme/web<') && expanded.includes('>acme/api<'));
    assert.ok(expanded.includes('data-ref="acme/web#12"') && expanded.includes('data-ref="acme/api#9"'));
  }
});

it('lists linked PR and issue references in the PRs tab even before PRs load', async () => {
  const { PrsTab } = await import('../../ui/components/PrsTab.js');
  const linked: TaskRecord = {
    ...task,
    githubIssue: undefined,
    links: [
      { issue: { owner: 'acme', repo: 'api', number: 34 } },
      { pr_url: 'https://github.com/acme/web/pull/12' },
    ],
  };
  const renderLinked = (workspaceRepos?: WorkstreamSnapshot['workspaceRepos'], tasks = [linked]) =>
    renderToStaticMarkup(createElement(I18nProvider, {
      rawLocale: 'en',
      children: createElement(PrsTab, {
        loadPrs: async () => ({ repo: 'acme/web', prs: [] }),
        onOpenExternal: noop,
        onMergePr: async () => {},
        tasks,
        workspaceRepos,
      }),
    }));

  const single = renderLinked([{
    id: 'r1', name: 'web', path: '/demo', github: { owner: 'acme', repo: 'web' },
  }], [{
    ...linked,
    links: [{ pr_url: 'https://github.com/acme/web/pull/12' }],
  }]);
  assert.ok(single.includes(translate('en', 'prs.linked')));
  assert.ok(single.includes('ws-pr-linked-row') && single.includes('PR #12'));
  assert.ok(!single.includes('ws-repo-badge'));

  const cross = renderLinked();
  assert.ok(cross.includes('Issue #34') && cross.includes('PR #12'));
  assert.ok(cross.includes('ws-repo-badge') && cross.includes('>acme/api<') && cross.includes('>acme/web<'));
  assert.ok(cross.includes('data-ref="acme/api#34"'));
});
