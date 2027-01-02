import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { HOST_REGISTRY } from '../../core/server/host-types.js';
import { ProjectPicker } from '../../core/server/picker.js';
import { WorkstreamStore, readPickerBinding } from '../../core/server/storage.js';
import type { PickerState, WorkerRunMeta, WorkstreamBrief, WorkstreamSnapshot } from '../../core/server/types.js';
import { otherHostInfo } from '../../ui/utils/orchestrator-messages.js';

const host = 'grok-bot';
it('注册 Grok Bot 的独立品牌和设置，不提供原生 Worker', () => {
  assert.deepEqual(HOST_REGISTRY[host], {
    id: host, displayName: 'Grok Bot', brand: 'grok', profilesFile: 'profiles.grok-bot.json',
    nativeProvider: null, workspaceMode: 'picker', uiTier: 'shared-web', wakeupMode: 'wait',
    installEntry: 'grok-bot/plugin.json',
  });
  for (const viewer of ['antigravity', 'claude-code', 'codex']) {
    assert.deepEqual(otherHostInfo({ host: viewer, state: { orchestratorHost: host } }),
      { name: 'Grok Bot', provider: 'grok' });
  }
});

it('桌面模型和独立界面共享绑定，阶段锁覆盖整个旧项目', async t => {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ws-picker-')));
  const a = path.join(home, 'A'), b = path.join(home, 'B'), data = path.join(home, 'data');
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const root of [a, b]) execFileSync('git', ['init', '-q', root]);
  const store = new WorkstreamStore({ workspaceRoot: a, pluginDataDir: data });
  store.initializeProject();
  const task = store.createTask({ title: '只属于 A 的任务', notes: '大'.repeat(200_000) });
  const context = path.join(data, 'active-context.json');
  const initial = JSON.stringify({ workspaceRoot: a, updatedAt: new Date().toISOString() });
  fs.writeFileSync(context, initial);
  let roots = 0;
  async function connect(expose?: string) {
    const client = new Client({ name: 'picker-test', version: '1' }, { capabilities: { roots: {} } });
    clients.push(client);
    client.setRequestHandler(ListRootsRequestSchema, async () => {
      roots++;
      return { roots: [{ uri: pathToFileURL(a).href }] };
    });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
      cwd: a,
      env: {
        HOME: home, WORKSTREAM_HOST: host, WORKSTREAM_DATA_DIR: data, WORKSTREAM_PROJECT_DIR: a,
        ...(expose && { WORKSTREAM_EXPOSE_APP_TOOLS: expose }),
      },
    }));
    return client;
  }
  const model = await connect();
  const ui = await connect('1');
  async function call(name: string, args: Record<string, unknown> = {}, error = false) {
    const client = name.startsWith('app_') ? ui : model;
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), error, name + JSON.stringify(result.content));
    if (error && !result.structuredContent) assert.match(JSON.stringify(result.content), /select_project/);
    return (result.structuredContent ?? {}) as Record<string, unknown>;
  }
  const snapshot = async () => await call('app_get_snapshot') as unknown as WorkstreamSnapshot & { truncated?: boolean };
  const select = (workspaceRoot: string) => call('select_project', { workspaceRoot });
  const untouched = () => {
    assert.deepEqual(fs.readdirSync(b), ['.git']);
    assert.equal(fs.readFileSync(context, 'utf8'), initial);
    assert.equal(fs.existsSync(path.join(store.workstreamDir, 'picker-binding.json')), false);
  };
  const dispatch = { title: '开发', prompt: '在所选仓库验证当前项目的绑定状态', taskId: task.id };

  await t.test('默认和显式关闭时都不注册界面工具或专属元数据', async () => {
    for (const client of [model, await connect('0')]) {
      const { tools } = await client.listTools();
      assert.ok(!tools.some(tool => tool.name.startsWith('app_')));
      for (const name of ['select_project', 'disconnect_project', 'open_workstream']) {
        assert.ok(tools.some(tool => tool.name === name));
      }
      assert.doesNotMatch(JSON.stringify(tools), /com\.google\.antigravity\/|openai\//);
      assert.equal((await client.callTool({ name: 'app_get_snapshot', arguments: {} })).isError, true);
    }
    assert.ok((await ui.listTools()).tools.some(tool => tool.name === 'app_merge_and_verify'));
  });

  await t.test('未选不泄露项目，拒绝派工、隐式绑定及无效路径', async () => {
    const empty = await call('open_workstream') as unknown as WorkstreamBrief;
    assert.equal(empty.state.workspaceRoot, '');
    assert.equal(empty.knownProjects?.[0].workspaceRoot, a);
    assert.equal(empty.pickerState?.bindingVersion, 0);
    assert.deepEqual(empty.activeTasks, []);
    assert.deepEqual(empty.ledger.recentHistory, []);
    assert.ok(!('detectedClis' in empty));
    assert.deepEqual(Object.keys(empty.knownProjects![0]).sort(), ['title', 'workspaceRoot']);
    await call('spawn_worker', dispatch, true);
    await call('list_tasks', {}, true);
    await call('list_tasks', { workspaceRoot: a }, true);
    await call('app_get_snapshot', { acceptActiveContextAfter: '2020-01-01' }, true);
    assert.equal(roots, 0);
    const hook = execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../hooks/track-workspace.mjs')], {
      env: { HOME: home, WORKSTREAM_HOST: host, WORKSTREAM_DATA_DIR: data },
      input: JSON.stringify({ conversationId: 'test', workspacePaths: [b] }), encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(hook), {});
    for (const root of ['.', home, context, store.workstreamDir, path.join(home, 'gone')]) {
      assert.equal((await call('select_project', { workspaceRoot: root }, true)).code, 'invalid_workspace');
    }
    untouched();
  });

  const worker: WorkerRunMeta = {
    taskSource: 'native', workerId: 'wrk_test', taskId: task.id, title: task.title,
    provider: 'codex', role: 'research', model: 'test', reasoningEffort: 'low',
    createdAt: task.createdAt, updatedAt: task.createdAt, orchestratorNotified: false, status: 'running',
  };
  await t.test('规范化路径，不认领无主项目，不抢占他端，围观时可离开', async () => {
    const alias = path.join(home, 'alias');
    fs.symlinkSync(a, alias);
    store.saveWorkerMeta(worker);
    assert.equal((await select(alias)).workspaceRoot, a);
    assert.ok(!store.getState().orchestratorHost);
    assert.equal((await snapshot()).pickerState?.locked, false);
    await call('list_tasks', { workspaceRoot: alias });
    await select(b);
    store.saveState({ orchestratorHost: 'codex' });
    await select(a);
    assert.equal(store.getState().orchestratorHost, 'codex');
    assert.equal((await snapshot()).pickerState?.locked, false);
    await call('disconnect_project');
    await select(a);
    await call('take_over_workstream');
    assert.equal(store.getState().orchestratorHost, host);
    untouched();
  });

  const blocked = async (source: WorkerRunMeta['taskSource'], busy: number, review: number) => {
    const snap = await snapshot();
    assert.equal(snap.truncated, true);
    assert.equal(snap.pickerState?.locked, true);
    for (const name of ['select_project', 'open_workstream', 'disconnect_project']) {
      const result = await call(name, name === 'disconnect_project' ? {} : { workspaceRoot: b }, true);
      assert.equal(result.code, 'project_locked');
      const lock = result.pickerState as PickerState;
      assert.equal(lock.busyCount, busy);
      assert.equal(lock.unreviewedCount, review);
      assert.ok(lock.blockingSources.includes(source));
      if (source === 'github_project') assert.match(lock.lockReason!, /设置.*任务源.*github_project.*复核/);
      untouched();
    }
  };
  for (const status of ['running', 'pending', 'completed', 'failed', 'interrupted'] as const) {
    await t.test('接手后阻止切仓与断开，截断不丢锁 ' + status, async () => {
      store.saveWorkerMeta({ ...worker, status, failureReason: status === 'interrupted' ? 'process_exited_unexpectedly' : null });
      const busy = Number(status === 'running' || status === 'pending');
      await blocked('native', busy, 1 - busy);
    });
  }
  await t.test('隐藏任务源单独或同时阻塞，明确复核路径', async () => {
    const hidden: WorkerRunMeta = { ...worker, taskSource: 'github_project', workerId: 'wrk_hidden', status: 'failed' };
    store.saveWorkerMeta(hidden);
    await blocked('github_project', 0, 2);
    store.saveWorkerMeta({ ...worker, status: 'interrupted' });
    await blocked('github_project', 0, 1);
    assert.ok(!(await snapshot()).workers.some(w => w.workerId === hidden.workerId));
    store.saveWorkerMeta({ ...hidden, status: 'pending' });
    await blocked('github_project', 1, 0);
    store.saveWorkerMeta({ ...hidden, archived: true });
    assert.equal((await snapshot()).pickerState?.locked, false);
  });

  await t.test('未锁定时打开异仓也不能改写绑定或初始化目标仓', async () => {
    await select(a);
    const before = readPickerBinding(data);
    assert.equal((await snapshot()).pickerState?.locked, false);
    await call('open_workstream', { workspaceRoot: b, orchestratorConversationId: 'wrong-project' }, true);
    assert.deepEqual(readPickerBinding(data), before);
    assert.equal(before.workspaceRoot, a);
    const opened = await call('open_workstream', { workspaceRoot: path.join(home, 'alias') }) as unknown as WorkstreamBrief;
    assert.equal(opened.state.workspaceRoot, a);
    assert.deepEqual(readPickerBinding(data), before);
    untouched();
  });

  await t.test('异仓参数和过时版本均无法写入目标仓', async () => {
    for (const [name, args] of [
      ['create_task', { title: '不可写入' }], ['spawn_worker', dispatch], ['list_tasks', {}],
      ['app_init_workstream', {}], ['app_get_snapshot', {}], ['app_update_worker_profile', { delegationMode: 'balanced' }],
      ['app_detect_clis', {}], ['app_send_worker_message', { workerId: worker.workerId, message: '继续' }],
    ] as const) await call(name, { ...args, workspaceRoot: b }, true);
    for (const name of ['disconnect_project', 'select_project']) {
      const args = name === 'select_project' ? { workspaceRoot: b } : {};
      assert.equal((await call(name, { ...args, expectedVersion: 0 }, true)).code, 'version_conflict');
    }
    untouched();
  });

  await t.test('主动中断、确认、归档、其他宿主接手后可切换', async () => {
    for (const patch of [{ status: 'interrupted' }, { status: 'completed' }, { status: 'failed', archived: true }] as const) {
      store.saveWorkerMeta({ ...worker, ...patch });
      if (patch.status === 'completed') await call('list_workers', { workerId: worker.workerId });
      await select(b);
      await select(a);
    }
    store.saveWorkerMeta(worker);
    store.saveState({ orchestratorHost: 'claude-code' });
    await select(b);
    await select(a);
    untouched();
  });

  await t.test('绑定锁内重新读取 Worker，等待期间切仓后拒绝恢复旧轮次', async () => {
    await call('take_over_workstream');
    const picker = new ProjectPicker(data);
    // 等另一进程确实排队后再发布结果，不依赖 MCP 启动或调度速度。
    async function waitForContender() {
      const deadline = Date.now() + 3000;
      while (!fs.readdirSync(path.join(data, 'locks')).some(name => name.startsWith('owner-'))) {
        assert.ok(Date.now() < deadline, '操作未进入绑定锁');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    store.saveWorkerMeta({ ...worker, status: 'interrupted' });
    const result = await picker.serialize(async () => {
      const pending = call('select_project', { workspaceRoot: b }, true);
      await waitForContender();
      store.saveWorkerMeta(worker);
      return { pending };
    });
    assert.ok('pending' in result);
    assert.equal((await result.pending).code, 'project_locked');
    store.saveWorkerMeta({ ...worker, status: 'interrupted' });
    const race = await picker.serialize(async () => {
      const resume = call('send_worker_message', { workerId: worker.workerId, message: '继续' }, true);
      await waitForContender();
      picker.change(b);
      return { resume };
    });
    assert.ok('resume' in race);
    assert.equal((await race.resume).code, 'version_conflict');
    await select(a);
    store.saveWorkerMeta(worker);
    const restarted = await connect();
    const opened = await restarted.callTool({ name: 'open_workstream', arguments: {} });
    assert.equal((opened.structuredContent as WorkstreamBrief).pickerState?.locked, true);
    untouched();
  });

  const moved = path.join(home, 'moved');
  await t.test('移动仓库后重选新路径，快照和后续请求都指向当前仓库', async () => {
    fs.renameSync(a, moved);
    await select(moved);
    const snap = await snapshot();
    assert.equal(snap.pickerState?.selectedWorkspaceRoot, moved);
    assert.equal(snap.pickerState?.locked, true);
    assert.equal(snap.state.workspaceRoot, moved);
    assert.equal(snap.state.workstreamDir, path.join(moved, '.workstream'));
    assert.equal(snap.tasks[0].id, task.id);
    assert.deepEqual(await call('app_list_prs', { workspaceRoot: snap.state.workspaceRoot }), { repo: null, prs: [] });
    await call('app_list_prs', { workspaceRoot: a }, true);
  });

  await t.test('失效目录允许断开或重新选择，重连后仍使用持久版本', async () => {
    fs.renameSync(moved, a);
    const invalid = await call('open_workstream') as unknown as WorkstreamBrief;
    assert.equal(invalid.state.workspaceRoot, '');
    assert.equal(invalid.pickerState?.locked, false);
    const version = readPickerBinding(data).bindingVersion;
    assert.equal((await call('disconnect_project', { expectedVersion: version })).bindingVersion, version + 1);
    const opened = await call('open_workstream', { workspaceRoot: b }) as unknown as WorkstreamBrief;
    assert.equal(opened.pickerState?.bindingVersion, version + 2);
    assert.equal(opened.state.workspaceRoot, b);
    assert.ok(fs.existsSync(path.join(b, '.workstream/state.json')));
    assert.equal(fs.readFileSync(context, 'utf8'), initial);
  });
});

it('Grok Bot 阶段锁汇总所有工作流，切到空流后仍不能离开原项目', async t => {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ws-picker-streams-')));
  const root = path.join(home, 'project');
  const other = path.join(home, 'other');
  const data = path.join(home, 'data');
  fs.mkdirSync(root);
  fs.mkdirSync(other);
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
  store.initializeProject('Main');
  const task = store.createTask({ title: '待复核任务' });
  const empty = store.createWorkstream({ name: 'Empty' }).stream;
  store.saveState({ orchestratorHost: 'grok-bot' });
  const now = new Date().toISOString();
  store.saveWorkerMeta({
    workerId: 'wrk_unreviewed', taskId: task.id, taskSource: 'native', title: task.title,
    role: 'implementation', provider: 'codex', model: 'm', reasoningEffort: 'low',
    status: 'completed', orchestratorNotified: false, createdAt: now, updatedAt: now,
  });
  const client = new Client({ name: 'picker-stream-test', version: '1' });
  t.after(async () => {
    await client.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
    cwd: root,
    env: {
      HOME: home, WORKSTREAM_HOST: 'grok-bot', WORKSTREAM_DATA_DIR: data,
      WORKSTREAM_PROJECT_DIR: root, WORKSTREAM_EXPOSE_APP_TOOLS: '1',
    },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
    return (result.structuredContent ?? {}) as Record<string, any>;
  };
  await call('select_project', { workspaceRoot: root });
  const before = await call('open_workstream') as unknown as WorkstreamBrief;
  assert.equal(before.pickerState?.locked, true);
  assert.equal(before.pickerState?.unreviewedCount, 1);
  await call('switch_workstream', { workstreamId: empty.id });
  const after = await call('open_workstream') as unknown as WorkstreamBrief;
  assert.equal(after.workstream?.id, empty.id);
  assert.equal(after.pickerState?.locked, true);
  assert.equal(after.pickerState?.unreviewedCount, 1);

  for (const [name, args] of [
    ['disconnect_project', {}],
    ['select_project', { workspaceRoot: other }],
  ] as const) {
    const blocked = await client.callTool({ name, arguments: args });
    assert.equal(blocked.isError, true);
    assert.equal((blocked.structuredContent as { code?: string } | undefined)?.code, 'project_locked');
  }
  assert.equal(readPickerBinding(data).workspaceRoot, root);
});

it('Grok Bot select_project 支持零仓工作区和多仓父目录并继续保留阶段锁', async t => {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ws-picker-multi-')));
  const zero = path.join(home, 'zero');
  const multi = path.join(home, 'multi');
  const data = path.join(home, 'data');
  fs.mkdirSync(zero);
  fs.mkdirSync(path.join(multi, 'web'), { recursive: true });
  fs.mkdirSync(path.join(multi, 'api'), { recursive: true });
  for (const repo of [path.join(multi, 'web'), path.join(multi, 'api')]) {
    execFileSync('git', ['init', '-q', repo]);
  }
  const client = new Client({ name: 'picker-multi-test', version: '1' });
  t.after(async () => {
    await client.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
    cwd: zero,
    env: { HOME: home, WORKSTREAM_HOST: 'grok-bot', WORKSTREAM_DATA_DIR: data },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
    return (result.structuredContent ?? {}) as Record<string, any>;
  };

  assert.equal((await call('select_project', { workspaceRoot: zero })).workspaceRoot, zero);
  const openedZero = await call('open_workstream');
  assert.equal(openedZero.state.workspaceRoot, zero);
  assert.equal(openedZero.state.initialized, false);
  assert.equal(fs.existsSync(path.join(zero, '.workstream')), false);

  const initialized = await call('open_workstream', { workspaceRoot: zero });
  assert.equal(initialized.state.workspaceRoot, zero);
  assert.equal(initialized.state.initialized, true);
  const task = await call('create_task', { title: 'Zero repo task' });
  assert.equal(task.task.title, 'Zero repo task');
  assert.ok(String(task.planPath).startsWith(path.join(zero, '.workstream') + path.sep));

  const selectedMulti = await call('select_project', { workspaceRoot: multi });
  assert.equal(selectedMulti.workspaceRoot, multi);
  const openedMulti = await call('open_workstream');
  assert.equal(openedMulti.state.workspaceRoot, multi);
  const openedMultiExplicit = await call('open_workstream', { workspaceRoot: multi });
  assert.equal(openedMultiExplicit.state.workspaceRoot, multi);
  assert.equal(fs.existsSync(path.join(multi, 'web', '.workstream')), false);
  assert.equal(fs.existsSync(path.join(multi, 'api', '.workstream')), false);

  const alias = path.join(home, 'zero-alias');
  fs.symlinkSync(zero, alias, 'dir');
  const blocked = await client.callTool({
    name: 'open_workstream', arguments: { workspaceRoot: path.join(alias, 'missing') },
  });
  assert.equal(blocked.isError, true);
});
