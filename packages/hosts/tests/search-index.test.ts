import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { listRegisteredHosts } from '../../core/server/host-types.js';
import { searchWorkstream, tokenize, type EmbeddingProvider, type SearchHit } from '../../core/server/search/index.js';
import { WorkstreamStore } from '../../core/server/storage.js';

function fixture(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-search-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspaceRoot = path.join(home, 'project');
  const pluginDataDir = path.join(home, 'plugin');
  const store = new WorkstreamStore({ workspaceRoot, pluginDataDir });
  store.initializeProject();
  const cache = path.join(store.workstreamDir, 'cache', 'search-index.json');
  return { store, workspaceRoot, pluginDataDir, home, cache };
}

it('中英文 BM25 排序，缓存丢失、损坏、编辑及删除后以事实源为准', async t => {
  const { workspaceRoot, store, cache } = fixture(t);
  assert.deepEqual(tokenize('Ｆoo索引 BAR'), ['foo', '索', '引', '索引', 'bar']);
  store.createTask({ title: 'Cache' });
  const best = store.createTask({ title: '索引', notes: 'CACHE 索引' });
  const search = () => searchWorkstream({ workspaceRoot, query: '索引 cache', kinds: ['task'] });
  const first = await search();
  assert.equal(first.length, 2);
  assert.equal(first[0].taskId, best.id);
  assert.ok(first[0].score > first[1].score);
  assert.equal(first[0].nextAction, 'read_task');
  fs.unlinkSync(cache);
  assert.deepEqual(await search(), first);
  fs.writeFileSync(cache, '{"partial":');
  assert.deepEqual(await search(), first);
  const damaged = JSON.parse(fs.readFileSync(cache, 'utf8'));
  damaged.index = { stale: 'forged' };
  fs.writeFileSync(cache, JSON.stringify(damaged));
  assert.deepEqual(await search(), first);
  assert.doesNotMatch(fs.readFileSync(cache, 'utf8'), /forged/);
  store.updateTask(best.id, { title: 'unrelated', notes: '' });
  assert.equal((await search()).length, 1);
  fs.rmSync(store.tasksDir, { recursive: true });
  assert.deepEqual(await search(), []);
  assert.ok(!fs.existsSync(store.tasksDir));
});

it('注入语义向量可匹配无共同词的文档，按模型版本复用并支持强制重建', async t => {
  const { workspaceRoot, store } = fixture(t);
  const car = store.createTask({ title: '汽车' });
  store.createTask({ title: '船' });
  const calls: string[] = [];
  const provider: EmbeddingProvider = {
    cacheKey: 'test-v1',
    async embed(text) {
      calls.push(text);
      return /汽车|car/.test(text) ? [2, 0] : [0, 1];
    },
  };
  const opts = { workspaceRoot, query: 'car', provider };
  const hits = await searchWorkstream({ ...opts, kinds: ['task'] });
  assert.deepEqual(hits.map(h => h.taskId), [car.id]);
  assert.equal(hits[0].score, 0.3);
  calls.length = 0;
  await searchWorkstream(opts);
  assert.deepEqual(calls, ['car']);
  await searchWorkstream({ ...opts, rebuild: true });
  assert.ok(calls.includes('汽车\n'));
  assert.deepEqual(await searchWorkstream({ workspaceRoot, query: 'car' }), []);
});

it('切换来源时隔离任务、计划、交付、混合线程、账本及关联产物，隐藏内容不传给嵌入模型', async t => {
  const { workspaceRoot, store } = fixture(t);
  for (const [source, title, id] of [
    ['native', 'orchid', 'TASK-1'], ['github_project', 'violet', 'TASK-2'],
  ] as const) {
    const task = store.createTask({ id, taskSource: source, title, links: [{ document: { path: 'shared/' + title + '.txt' } }] });
    fs.writeFileSync(store.taskPlanPath(id), title + ' plan');
    fs.writeFileSync(path.join(store.sharedDir, title + '.txt'), title + ' linked');
    fs.mkdirSync(path.join(store.sharedDir, id));
    fs.writeFileSync(path.join(store.sharedDir, id, 'result.md'), title + ' scoped');
    const workerId = 'wrk_' + title;
    store.saveWorkerMeta({
      workerId, taskId: id, taskSource: source, title, role: 'implementation', provider: 'codex',
      model: 'm', reasoningEffort: 'low', status: 'completed', orchestratorNotified: false,
      createdAt: task.createdAt, updatedAt: task.updatedAt,
    });
    store.saveHandoff({
      workerId, taskId: id, successState: 'success', returnToOrchestrator: true, timestamp: task.updatedAt,
      handoff: { salientSummary: title, whatWasImplemented: 'done', whatWasLeftUndone: '',
        verification: { commandsRun: [] }, discoveredIssues: [] },
    });
    const post = store.postThreadUpdate({ text: title + ' `' + id + '`' });
    store.postThreadUpdate({ text: 'reply' + title, threadId: post.threadId });
    store.updateLedger({ historyEntry: id + ' ' + title });
  }
  store.postThreadUpdate({ text: 'mixed TASK-1 TASK-2' });
  store.updateLedger({ current: 'unscoped' });
  for (const [taskSource, visible, hidden] of [
    ['native', 'orchid', 'violet'], ['github_project', 'violet', 'orchid'], ['native', 'orchid', 'violet'],
  ] as const) {
    store.saveState({ taskSource });
    const hits = await searchWorkstream({ workspaceRoot, query: visible });
    assert.deepEqual(hits.map(h => h.kind).sort(), ['artifact', 'artifact', 'handoff', 'ledger', 'ledger', 'plan', 'task']);
    assert.ok(hits.every(h => h.taskSource === taskSource && h.taskId));
    assert.equal(hits.find(h => h.kind === 'handoff')?.workerId, 'wrk_' + visible);
    for (const query of [hidden, 'mixed']) assert.deepEqual(await searchWorkstream({ workspaceRoot, query }), []);
    assert.deepEqual(await searchWorkstream({ workspaceRoot, query: 'reply' + hidden }), []);
    const calls: string[] = [];
    await searchWorkstream({ workspaceRoot, query: visible, provider: { embed(text) { calls.push(text); return [1]; } } });
    assert.ok(!calls.some(text => text.includes(hidden)));
    assert.equal((await searchWorkstream({ workspaceRoot, query: 'unscoped' }))[0].taskSource, 'shared');
  }
});

it('限量读取文本，不跟随共享文件、目录或缓存链接', async t => {
  const { store, workspaceRoot, home, cache } = fixture(t);
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'forbidden');
  fs.symlinkSync(outside, path.join(store.sharedDir, 'external'));
  fs.symlinkSync(path.join(outside, 'private.txt'), path.join(store.sharedDir, 'external.txt'));
  fs.symlinkSync(outside, path.dirname(cache));
  fs.writeFileSync(path.join(store.sharedDir, 'large.md'), 'prefix ' + 'x'.repeat(1000000) + ' forbidden');
  assert.deepEqual(await searchWorkstream({ workspaceRoot, query: 'forbidden' }), []);
  const [hit] = await searchWorkstream({ workspaceRoot, query: 'prefix' });
  assert.equal(hit.artifactPath, 'shared/large.md');
  assert.ok(hit.snippet.length < 200);
  assert.deepEqual(fs.readdirSync(outside), ['private.txt']);
});

it('去重后限制条数，等待嵌入时切换来源不返回旧结果', async t => {
  const { store, workspaceRoot } = fixture(t);
  store.updateLedger({ current: 'release', historyEntry: 'release' });
  const query = 'release';
  for (let i = 0; i < 24; i++) fs.writeFileSync(path.join(store.sharedDir, i + '.txt'), query);
  assert.equal((await searchWorkstream({ workspaceRoot, query, kinds: ['ledger'] })).length, 1);
  assert.equal((await searchWorkstream({ workspaceRoot, query })).length, 8);
  assert.equal((await searchWorkstream({ workspaceRoot, query, limit: 50 })).length, 20);
  store.createTask({ title: 'local' });
  const provider: EmbeddingProvider = {
    async embed(text) {
      if (text === 'local') store.saveState({ taskSource: 'github_project' });
      return [1];
    },
  };
  assert.deepEqual(await searchWorkstream({ workspaceRoot, query: 'local', provider }), []);
});

for (const { id, workspaceMode } of listRegisteredHosts()) {
  it(id + ' 模型通道按需检索，校验项目、只读、简报隔离与完整响应预算', async t => {
    const { home, store, workspaceRoot, pluginDataDir, cache } = fixture(t);
    const picker = workspaceMode === 'picker';
    const empty = path.join(home, 'empty');
    fs.mkdirSync(empty);
    execFileSync('git', ['init', '-q', workspaceRoot]);
    store.saveState({ orchestratorHost: id === 'codex' ? 'antigravity' : 'codex' });
    store.createTask({ title: 'Visible', notes: 'needle' });
    store.createTask({ title: 'needle private', taskSource: 'github_project', id: 'TASK-29' });
    store.updateLedger({ current: 'testing' });
    const before = fs.readFileSync(store.statePath, 'utf8');
    const client = new Client({ name: 'search-test', version: '1' });
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({
      command: process.execPath, cwd: home,
      args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
      env: { HOME: home, WORKSTREAM_DATA_DIR: pluginDataDir, WORKSTREAM_HOST: id, WORKSTREAM_EXPOSE_APP_TOOLS: '0' },
    }));
    const tool = (await client.listTools()).tools.find(tool => tool.name === 'search_workstream');
    assert.equal(tool?.annotations?.readOnlyHint, true);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const bytes = Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 9999, result })) + 1;
      assert.ok(bytes < 8192, name + ' ' + bytes);
      if (name === 'open_workstream' || args.limit === 20) t.diagnostic(name + ' bytes=' + bytes);
      return result;
    };
    const search = async (args = {}) => {
      const result = await call('search_workstream', { workspaceRoot, query: 'needle', ...args });
      return { ...result, isError: result.isError, structuredContent: result.structuredContent as { hits: SearchHit[]; truncated: boolean } };
    };
    if (picker) {
      assert.equal((await search()).isError, true);
      assert.notEqual((await call('select_project', { workspaceRoot })).isError, true);
    }
    assert.equal((await search({ workspaceRoot: '/' })).isError, true);
    const uninitialized = await search({ workspaceRoot: empty });
    if (picker) assert.equal(uninitialized.isError, true);
    else assert.deepEqual(uninitialized.structuredContent?.hits, []);
    assert.deepEqual(fs.readdirSync(empty), []);
    for (const args of [{ query: '  ' }, { limit: 21 }, { kinds: ['x'.repeat(10000)] }, { kinds: Array(1000).fill('x') }]) {
      assert.equal((await search(args)).isError, true);
    }
    assert.ok(!fs.existsSync(cache));
    const hit = await search({ kinds: ['task'], taskSource: 'github_project' });
    assert.equal(hit.structuredContent.hits.length, 1);
    assert.doesNotMatch(JSON.stringify(hit), /private/);
    assert.equal(fs.readFileSync(store.statePath, 'utf8'), before);
    const open = () => call('open_workstream', { workspaceRoot });
    const brief = await open();
    for (let i = 0; i < 35; i++) {
      fs.writeFileSync(path.join(store.sharedDir, i + '.md'), 'marker ' + '检索\\"🚂'.repeat(1500));
    }
    const full = await search({ query: 'marker', limit: 20, rebuild: true });
    const hits = full.structuredContent.hits;
    assert.ok(hits.length > 0 && hits.length < 20);
    assert.equal(full.structuredContent?.truncated, true);
    assert.doesNotMatch(JSON.stringify(full), /detectedClis/);
    const after = await open();
    assert.doesNotMatch(JSON.stringify(after), /marker|search-index/);
    assert.deepEqual(after.structuredContent, brief.structuredContent);
  });
}
