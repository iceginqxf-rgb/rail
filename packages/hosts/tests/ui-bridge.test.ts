import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { App, type McpUiStyles } from '@modelcontextprotocol/ext-apps';
import { createMcpAppBridge } from '../../ui/bridge/mcp-app-bridge.js';
import type { UiHostBridge, UiTheme, UiToolResult } from '../../ui/bridge/types.js';
import { createFallbackSnapshot } from '../../ui/utils/fallback-snapshot.js';

it('registers SDK listeners before connecting and translates early events and host context', async t => {
  const bridge = createMcpAppBridge();
  assert.equal(bridge.hostId, 'antigravity');
  assert.equal(bridge.workspaceMode, 'host-bound');
  const inputs: unknown[] = [], results: UiToolResult[] = [], themes: UiTheme[] = [];
  const stopInput = bridge.onToolInput(input => inputs.push(input));
  const stopResult = bridge.onToolResult(result => results.push(result));
  const stopTheme = bridge.theme.subscribe(theme => themes.push(theme));
  const variables = { '--color-text-primary': '#abc' } as McpUiStyles;
  const connect = t.mock.method(App.prototype, 'connect', async function (this: App) {
    assert.equal(typeof this.ontoolinput, 'function');
    assert.equal(typeof this.ontoolresult, 'function');
    assert.equal(typeof this.onhostcontextchanged, 'function');
    this.ontoolinput!({ arguments: { id: 1 } });
    this.ontoolresult!({ content: [], structuredContent: { id: 1 } });
    this.onhostcontextchanged!({ theme: 'dark', styles: { variables }, locale: 'zh-CN' });
  });
  t.mock.method(App.prototype, 'getHostContext', () => ({ theme: 'light', locale: 'en' }));
  await Promise.all([bridge.connect(), bridge.connect()]);
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(inputs, [{ id: 1 }]);
  assert.deepEqual(results[0].structuredContent, { id: 1 });
  assert.deepEqual(themes, [{ theme: 'dark', variables, locale: 'zh-CN' }]);
  assert.equal(bridge.theme.read().theme, 'light');
  stopInput();
  stopResult();
  stopTheme();
  const app = connect.mock.calls[0].this as App;
  app.ontoolinput!({});
  app.ontoolresult!({ content: [] });
  app.onhostcontextchanged!({ theme: 'light' });
  assert.deepEqual([inputs.length, results.length, themes.length], [1, 1, 1]);
});

it('preserves tool arguments, timeouts, business errors, transport failures and message refusal', async t => {
  t.mock.method(App.prototype, 'connect', async () => {});
  const bridge = createMcpAppBridge();
  await bridge.connect();
  const request = { name: 'app_merge_and_verify', arguments: { workspaceRoot: '/a', verify: true } };
  const options = { timeout: 900000 };
  const call = t.mock.method(App.prototype, 'callServerTool', async () => ({
    isError: true, structuredContent: { staleApproval: true },
    content: [{ type: 'text', text: 'still' }, { type: 'text', text: 'pending' }],
  }));
  assert.deepEqual(await bridge.callTool(request, options), {
    isError: true, structuredContent: { staleApproval: true }, text: 'still pending',
  });
  assert.deepEqual(call.mock.calls[0].arguments, [request, options]);
  call.mock.mockImplementation(async () => { throw Error('offline'); });
  await assert.rejects(bridge.callTool(request), /offline/);

  const send = t.mock.method(App.prototype, 'sendMessage', async () => ({ isError: true }));
  assert.equal(await bridge.sendToOrchestrator('hello'), false);
  assert.deepEqual(send.mock.calls[0].arguments, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]);
  send.mock.mockImplementation(async () => ({ isError: false }));
  assert.equal(await bridge.sendToOrchestrator('retry'), true);
  send.mock.mockImplementation(async () => { throw Error('offline'); });
  await assert.rejects(bridge.sendToOrchestrator('retry'), /offline/);

  const open = t.mock.method(App.prototype, 'request', async () => ({ isError: false }));
  await bridge.openFile('/a/plan.md');
  await bridge.openFile('file:///a/plan.md');
  for (const { arguments: args } of open.mock.calls) {
    assert.deepEqual(args[0], {
      method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri: 'file:///a/plan.md' },
    });
  }
  open.mock.mockImplementation(async () => ({ isError: true }));
  assert.equal(await bridge.openFile('/a/plan.md'), 'manual');
});

it('按宿主能力打开本地文件，拒绝或缺少能力时准确反馈复制结果', async t => {
  t.mock.method(App.prototype, 'connect', async () => {});
  const capabilities = t.mock.method(App.prototype, 'getHostCapabilities', () => ({ experimental: { 'openai/files': {} } }));
  const open = t.mock.method(App.prototype, 'request', async () => ({}));
  const bridge = createMcpAppBridge({ hostId: 'codex' });
  assert.equal(bridge.hostId, 'codex');
  await bridge.connect();
  await bridge.openFile('file:///demo/a%20b.md');
  assert.deepEqual(open.mock.calls[0].arguments[0], { method: 'openai/files/open', params: { path: '/demo/a b.md' } });

  const copies: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (path: string) => { copies.push(path); },
  } });
  t.after(() => Reflect.deleteProperty(navigator, 'clipboard'));
  open.mock.mockImplementation(async () => { throw Error('拒绝打开'); });
  assert.equal(await bridge.openFile('/demo/b.md'), 'copied');
  capabilities.mock.mockImplementation(() => ({}));
  for (const hostId of ['codex', 'claude-code'] as const) {
    const other = createMcpAppBridge({ hostId });
    assert.equal(other.hostId, hostId);
    await other.connect();
    assert.equal(await other.openFile('/demo/c.md'), 'copied');
  }
  assert.equal(open.mock.callCount(), 2);
  assert.deepEqual(copies, ['/demo/b.md', '/demo/c.md', '/demo/c.md']);
  t.mock.method(navigator.clipboard, 'writeText', async () => { throw Error('拒绝复制'); });
  assert.equal(await bridge.openFile('/demo/d.md'), 'manual');
});

// Self-contained so the browser probe can run this type-checked host without the SDK.
function mockPage(snapshot: Record<string, unknown>) {
  const messages: string[] = [], copies: string[] = [], writes: Record<string, unknown>[] = [];
  const polls: Record<string, unknown>[] = [];
  const acks: Record<string, unknown>[] = [];
  const ackResults: (UiToolResult | Error)[] = [];
  const deliveries: (boolean | Error)[] = [];
  const themes = new Set<(theme: UiTheme) => void>();
  const results = new Set<(result: UiToolResult) => void>();
  const bridge: UiHostBridge = {
    hostId: 'grok-bot', workspaceMode: 'picker',
    async connect() {},
    onToolInput() { return () => {}; },
    onToolResult(listener) {
      results.add(listener);
      return () => results.delete(listener);
    },
    theme: {
      read() { return { theme: 'dark', locale: 'en' }; },
      subscribe(listener) {
        themes.add(listener);
        return () => themes.delete(listener);
      },
    },
    async callTool({ name, arguments: args }) {
      if (name === 'select_project' || name === 'disconnect_project') {
        writes.push({ name, ...args });
        const picker = snapshot.pickerState as { bindingVersion: number; selectedWorkspaceRoot: string | null };
        if (args.expectedVersion !== picker.bindingVersion || args.workspaceRoot === '/denied') return { isError: true };
        const target = args.workspaceRoot === '/alias' ? '/canonical' : args.workspaceRoot as string ?? null;
        if (target !== picker.selectedWorkspaceRoot) picker.bindingVersion++;
        picker.selectedWorkspaceRoot = target;
        Object.assign(snapshot.state as object, { workspaceRoot: picker.selectedWorkspaceRoot ?? '', orchestratorHost: null });
        snapshot.workers = [];
        return { structuredContent: { bindingVersion: picker.bindingVersion, workspaceRoot: target } };
      }
      if (name === 'app_get_snapshot') {
        polls.push(args);
        return { structuredContent: structuredClone(snapshot) };
      }
      if (name === 'app_answer_question') {
        writes.push(args);
        snapshot.pendingQuestions = [];
      }
      if (name === 'app_ack_worker_event') {
        acks.push(args);
        const result = ackResults.shift();
        if (result instanceof Error) throw result;
        return result ?? {};
      }
      return {};
    },
    canSendToOrchestrator: true,
    async sendToOrchestrator(text) {
      messages.push(text);
      const delivery = deliveries.shift();
      if (delivery instanceof Error) throw delivery;
      return delivery ?? true;
    },
    async copyText(text) { copies.push(text); },
    async openExternal() {},
    async openFile() { return 'manual' as const; },
  };
  return { bridge, messages, writes, polls, copies, themes, results, acks, ackResults, deliveries };
}

const chrome = process.env.CHROME_BIN;
if (chrome) it('drives the real sidebar through an injected page without loading the MCP App SDK', async t => {
  const { build } = await import('vite');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-bridge-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const snap = createFallbackSnapshot();
  Object.assign(snap.state, { workspaceRoot: '/demo', initialized: true, orchestratorHost: 'claude-code' });
  snap.pickerState = {
    selectedWorkspaceRoot: '/demo', bindingVersion: 1, locked: true, lockReason: '待复核',
    busyCount: 0, unreviewedCount: 1, blockingSources: ['github_project'],
  };
  snap.knownProjects = [{ workspaceRoot: '/next', title: 'Next', lastOpenedAt: '', taskCount: 0, runningWorkerCount: 0 }];
  snap.workers = [{
    workerId: 'wrk_report', taskId: 'TASK-233', title: 'Bridge', status: 'completed',
    role: 'implementation', provider: 'codex', model: 'model', reasoningEffort: 'high',
    createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(), orchestratorNotified: false,
  }];
  snap.sharedFiles = [{ relativePath: 'a.md', absolutePath: '/demo/a.md', sizeBytes: 1, updatedAt: new Date().toISOString() }];
  snap.pendingQuestions = [{
    id: 'q1', owner: 'orchestrator', status: 'pending', createdAt: new Date().toISOString(),
    questions: [{ header: 'Size', question: 'Which size?', options: ['Small'], context: '' }],
  }];
  const cli = { path: null, binary: null, suggestedModels: [], supportsResume: true, supportsOutputSchema: true };
  snap.detectedClis = [
    { ...cli, provider: 'droid', label: 'Droid', available: false, installState: 'error',
      installMessage: 'failed', installCommand: 'install droid' },
    { ...cli, provider: 'codex', label: 'Codex', available: true, authStatus: 'unauthenticated', loginCommand: 'codex login' },
  ];
  const entry = path.resolve(import.meta.dirname, 'bridge-probe.tsx');
  const probe = `
    import { createRoot } from 'react-dom/client';
    import { App } from '../../ui/App';
    import { ElectronIpcBridge } from '../../../apps/desktop/src/renderer/src/bridge/electron-ipc-bridge';
    const snapshot = { ...${JSON.stringify(snap)}, host: 'grok-bot' };
    const page = (${mockPage.toString()})(snapshot);
    const { bridge, messages, polls, writes, copies, themes, results, acks, deliveries } = page;
    const root = createRoot(document.querySelector('#root'));
    const tick = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
    const check = (ok, label) => { if (!ok) throw Error(label); };
    const click = async (selector, i = 0) => {
      const el = [...document.querySelectorAll(selector)].at(i);
      check(el, selector);
      el.click();
      await tick();
    };
    async function checkBrief() {
      const full = structuredClone(snapshot);
      delete full.pickerState;
      full.host = 'codex';
      full.tasks = [{ id: 'TASK-233', title: '完整任务', status: 'todo', notes: '', links: [], updatedAt: new Date().toISOString() }];
      const app = (${mockPage.toString()})(full);
      const read = app.bridge.callTool;
      let release;
      const bound = { ...app.bridge, hostId: 'codex', workspaceMode: 'host-bound',
        async callTool(req) {
          if (req.name === 'app_get_snapshot' && !release) return new Promise(resolve => { release = resolve; });
          if (req.name === 'app_list_prs') return { structuredContent: { repo: 'org/demo', prs: [] } };
          return read(req);
        }
      };
      root.render(<App bridge={bound} />);
      await tick(300);
      check(release, '初始轮询未发出');
      const send = (workspaceRoot, workspaceBlockedReason) => {
        for (const listener of app.results) listener({ structuredContent: {
          state: { workspaceRoot }, board: {}, workers: { active: [] }, activeTasks: [], workspaceBlockedReason,
        } });
      };
      send('/demo');
      check(app.polls.length === 1 && app.polls[0].workspaceRoot === '/demo', '收到简报未立即按项目请求全景');
      await tick();
      release({ structuredContent: { ...full, state: { ...full.state, workspaceRoot: '/old' }, tasks: [] } });
      await tick();
      check(document.body.innerText.includes('完整任务'), '任务全景被旧轮询覆盖');
      await click('.ws-dtab', 1);
      check(document.querySelector('.ws-agent-row'), '缺少 Worker');
      await click('.ws-dtab', 2);
      check(document.querySelector('.ws-decision-confirm'), '缺少待答问题');
      for (const [index, selector] of [[2, '[title="Refresh PRs"]'], [3, '.ws-file-card'], [5, '.ws-cli-copy']]) {
        await click('.ws-plus-wrap > button');
        await click('.ws-popover-item', index);
        check(document.querySelector(selector), '缺少面板 ' + selector);
      }
      send('', 'non_project_dir');
      await tick();
      check(document.body.innerText.includes('Not a project folder'), '受阻状态被覆盖');
      full.state.workspaceRoot = '';
      send('');
      await tick();
      check(document.body.innerText.includes('Connect to this project'), '未回到未绑定状态');
      root.render(null);
      await tick();
    }
    async function checkSnapshotRetry() {
      const app = (${mockPage.toString()})(snapshot);
      let attempts = 0;
      const host = {
        ...app.bridge, workspaceMode: 'host-bound', pushesSnapshots: true, canSendToOrchestrator: false,
        async connect() {
          if (++attempts === 1) throw Error('Snapshot unavailable');
          for (const listener of app.results) listener({ structuredContent: structuredClone(snapshot) });
        }
      };
      root.render(<App bridge={host} />);
      await tick(150);
      check(document.querySelector('main [role="alert"] button'), '首个快照失败后未提供重试');
      await click('main [role="alert"] button');
      check(attempts === 2 && !app.polls.length && !document.querySelector('main [role="alert"]'),
        '未重新建立推送连接');
      await click('.ws-dtab', 1);
      check(document.querySelector('.ws-agent-row'), '重试后未显示项目快照');
      root.render(null);
      await tick();
      check(!app.results.size && !app.themes.size, '重试后残留订阅');
    }
    async function checkElectron() {
      const project = structuredClone(snapshot);
      delete project.pickerState;
      const html = document.documentElement;
      html.lang = 'en';
      Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
      const listeners = new Set(), saved = [], watches = [];
      let malformed = false;
      window.rail = { workstream: {
        async watchProject(path) { watches.push(path); },
        onUpdated(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async callTool(path, name, args) {
          check(path === '/demo', '桌面项目路径错误');
          if (name === 'app_get_snapshot') {
            const data = structuredClone(project);
            if (malformed) delete data.profiles;
            return { structuredContent: data };
          }
          if (name === 'app_answer_question') {
            saved.push(args);
            project.pendingQuestions = [];
            return {};
          }
          throw Error(name);
        }
      } };
      const desktop = new ElectronIpcBridge('/demo');
      let sends = 0;
      desktop.sendToOrchestrator = async () => { sends++; return false; };
      root.render(<App bridge={desktop} />);
      await tick(150);
      await click('.ws-dtab', 2);
      await click('.ws-decision-confirm');
      check(saved.length === 1 && saved[0].questionSetId === 'q1' && saved[0].answers[0].answer === 'Small',
        '桌面回答未保存');
      check(!sends && !document.querySelector('.ws-inbox-batch-bar'), '桌面回答进入了聊天转发队列');
      check(document.querySelector('.ws-toast')?.innerText === 'Answer saved', '桌面回答未提示保存成功');
      const panelLanguage = () => document.querySelector('.ws-shell')?.lang;
      check(html.lang === 'en' && panelLanguage() === 'en', '面板覆盖了桌面语言');
      html.lang = 'fr';
      await tick();
      check(panelLanguage() === 'fr', '面板没有跟随桌面语言更新');
      project.profiles.uiLanguage = 'zh-CN';
      for (const update of listeners) update({ scope: 'project', workspaceRoot: '/demo' });
      await tick();
      check(html.lang === 'fr' && panelLanguage() === 'zh-CN', '面板偏好写回了桌面文档');
      root.render(null);
      await tick();

      malformed = true;
      root.render(<App bridge={desktop} />);
      await tick(150);
      check(!listeners.size && watches.at(-1) === null, '快照缺少 profiles 时未清理订阅');
      check(document.querySelector('main [role="alert"] button'), '快照缺少 profiles 时没有重试入口');
      malformed = false;
      await click('main [role="alert"] button');
      await click('.ws-dtab', 1);
      check(document.querySelector('.ws-agent-row') && listeners.size === 1, '桌面快照重试没有恢复项目');
      root.render(null);
      await tick();
      check(!listeners.size, '桌面重试后残留订阅');
      delete navigator.language;
      delete window.rail;
      html.lang = 'en';
    }
    async function run() {
      await checkElectron();
      await checkSnapshotRetry();
      await checkBrief();
      root.render(<App bridge={bridge} />);
      await tick(350);
      check(polls.length === 1 && !Object.keys(polls[0]).length, 'initial poll');
      for (const result of results) result({ structuredContent: {
        state: snapshot.state, pickerState: snapshot.pickerState, board: {}, activeTasks: [], workers: { active: [] },
      } });
      check(polls[1]?.workspaceRoot === '/demo', '选仓模式未按简报请求项目全景');
      await tick();
      const html = document.documentElement;
      check(html.dataset.theme === 'dark', 'initial theme');
      for (const change of themes) change({ theme: 'light', variables: { '--font-sans': 'demo' } });
      check(html.style.colorScheme === 'light' && html.style.getPropertyValue('--font-sans') === 'demo', 'theme update');
      check(document.body.innerText.includes('Claude Code'), 'current orchestrator');
      await click('.ws-take-over button');
      check(messages[0].includes('take_over_workstream') && messages[0].includes('"/demo"'), 'takeover');
      await click('.ws-dtab', 2);
      deliveries.push(false);
      await click('.ws-decision-confirm');
      check(writes[0].questionSetId === 'q1' && writes[0].workspaceRoot === '/demo', 'record answer');
      check(messages[1].includes('Size: Small') && document.body.innerText.includes('Failed to send'), 'refusal');
      for (const result of results) result({ structuredContent: structuredClone(snapshot) });
      await tick();
      check(messages.length === 2, 'unexpected auto-retry');
      await click('.ws-inbox-batch-bar-send');
      check(messages.length === 3 && messages[2] === messages[1] && writes.length === 1, 'retry only message');
      check(!document.querySelector('.ws-inbox-batch-bar-send'), 'retry cleared');
      await click('.ws-dtab', 1);
      const report = async (label = 'Report to Orchestrator') => {
        await click('.ws-agent-row .ws-icon-btn');
        check(document.querySelector('.ws-agent-menu')?.innerText.includes(label), 'missing report');
        await click('.ws-agent-menu .ws-popover-item', 1);
      };
      for (const failure of [false, Error('offline')]) {
        deliveries.push(failure);
        await report();
        check(!acks.length, 'acknowledged undelivered worker report');
        check(document.querySelector('.ws-toast')?.innerText.includes('Failed to send message'), 'missing report failure');
      }
      await report();
      check(messages.slice(-3).every(text => text.includes('wrk_report')), 'worker report retries');
      check(acks.length === 1 && acks[0].workerId === 'wrk_report' && acks[0].workspaceRoot === '/demo' &&
        acks[0].finishedAt === snapshot.workers[0].finishedAt, 'acknowledge only delivered report');
      check(document.body.innerText.includes('Update sent to Orchestrator'), 'missing report success');
      for (const [failure, locale, label, expected] of [
        [Error('offline'), 'zh-CN', '汇报给协调者', '消息已送达，但状态确认失败，请勿重复发送。'],
        [{ isError: true }, 'en', 'Report to Orchestrator', 'Message delivered, but status confirmation failed. Do not resend.'],
      ]) {
        for (const change of themes) change({ locale });
        await tick();
        const sent = messages.length, attempted = acks.length, refreshed = polls.length;
        page.ackResults.push(failure);
        await report(label);
        const notice = document.querySelector('.ws-toast')?.innerText;
        check(notice === expected, 'ack failure: ' + notice);
        check(messages.length === sent + 1 && acks.length === attempted + 1, 'duplicate report or acknowledgment');
        check(polls.length > refreshed, 'missing status refresh');
      }
      deliveries.push(false);
      await click('.ws-take-over button');
      check(document.body.innerText.includes('Send /workstream in chat'), 'missing takeover refusal hint');
      await click('.ws-plus-wrap > button');
      await click('.ws-popover-item', -1);
      await click('.ws-cli-copy');
      await click('.ws-cli-copy', 1);
      check(copies.join() === 'install droid,codex login', 'copy commands');
      await click('.ws-plus-wrap > button');
      await click('.ws-popover-item', 3);
      for (const [locale, copied, label, close] of [
        ['en', 'File path copied', 'File path to copy', 'Close'],
        ['zh-CN', '已复制文件路径', '可复制的文件路径', '关闭'],
      ]) {
        for (const change of themes) change({ locale });
        await tick();
        bridge.openFile = async () => 'copied';
        await click('.ws-file-card button');
        check(document.querySelector('.ws-toast')?.innerText === copied, '复制提示语言错误');
        bridge.openFile = async () => 'manual';
        await click('.ws-file-card button');
        const selector = 'input[aria-label="' + label + '"]';
        const path = document.querySelector(selector);
        check(path?.readOnly && path.value === '/demo/a.md', '文件路径不可复制');
        path.focus();
        check(path.selectionEnd === path.value.length && !path.selectionStart, '未选中完整路径');
        check(path.nextElementSibling?.innerText === close, '关闭按钮语言错误');
        await click(selector + ' + button');
        check(!path.isConnected, '关闭失败');
      }
      const picker = () => document.querySelector('.ws-picker');
      check(picker().querySelectorAll(':disabled').length >= 4 && picker().innerText.includes('GitHub'), '锁定与任务源提示');
      snapshot.pickerState.locked = false;
      const old = structuredClone(snapshot);
      for (const result of results) result({ structuredContent: old });
      await tick();
      const select = picker().querySelector('select');
      const sentBeforeSwitch = messages.length;
      select.value = '/next';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await tick();
      check(writes.at(-1).expectedVersion === 1 && writes.at(-1).workspaceRoot === '/next', '已知项目切换');
      check(messages.length === sentBeforeSwitch + 1 && messages.at(-1).includes('/demo') &&
        messages.at(-1).includes('/next') && !document.querySelector('.ws-picker-relay'), '成功切仓只通知一次');
      for (const result of results) result({ structuredContent: old });
      await tick();
      check(picker().querySelector('option').textContent === '/next' && !document.querySelector('.ws-file-card'), '迟到快照覆盖了新项目');
      await click('.ws-picker button');
      check(writes.at(-1).name === 'disconnect_project' && writes.at(-1).expectedVersion === 2, '断开连接');
      async function choose(path) {
        const input = picker().querySelector('input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, path);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await tick();
        await click('.ws-picker button', -1);
        check(writes.at(-1).workspaceRoot === path, '绝对路径选择失败');
      }
      await choose('/manual');
      check(!picker().querySelector('input').value, '未清空输入');
      await choose('/manual');
      await choose('/denied');
      check(messages.length === sentBeforeSwitch + 1 && !document.querySelector('.ws-picker-relay'),
        '断开、首次选择、重复选择或拒绝切换误发了通知');
      for (const [from, requested, to, delivery] of [
        ['/manual', '/alias', '/canonical', false],
        ['/canonical', '/offline', '/offline', Error('offline')],
        ['/offline', '/unsupported', '/unsupported', null],
      ]) {
        const count = messages.length;
        if (delivery === null) bridge.canSendToOrchestrator = false;
        else deliveries.push(delivery);
        await choose(requested);
        const text = document.querySelector('.ws-picker-relay textarea');
        check(text?.readOnly && text.value.includes(from) && text.value.includes(to), '缺少新旧仓库的转达文本');
        check(delivery === null ? messages.length === count : messages.length === count + 1 &&
          messages.at(-1) === text.value, '通知次数或转达内容不符');
        await click('.ws-picker-relay button');
        check(copies.at(-1) === text.value, '未复制转达文本');
      }
      await click('.ws-picker button');
      check(!document.querySelector('.ws-picker-relay'), '断开后残留旧项目提示');
      root.unmount();
      check(!results.size && !themes.size, 'unsubscribe');
      return 'PASS';
    }
    run().catch(String).then(result => document.body.textContent = result);
  `;
  const output = await build({
    configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'bridge-probe', enforce: 'pre',
      resolveId: id => id === entry ? id : null,
      load: id => id === entry ? probe : null,
    }],
    build: {
      write: false, lib: { entry, formats: ['iife'], name: 'BridgeProbe' },
      rollupOptions: { external: ['@modelcontextprotocol/ext-apps'] },
    },
  });
  assert.ok(Array.isArray(output));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="probe.js"></script>');
  const html = execFileSync(chrome, [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--virtual-time-budget=9000',
    '--user-data-dir=' + path.join(tmp, 'chrome'), '--dump-dom', pathToFileURL(page).href,
  ], { encoding: 'utf8', timeout: 30000, stdio: 'pipe' });
  assert.match(html.slice(0, 500), /<body>PASS<\/body>/);
});
