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

async function assertInvisible(f: ReturnType<typeof fixture>, ...markers: string[]) {
  const { workspaceRoot, cache } = f;
  const embedded: string[] = [];
  const provider: EmbeddingProvider = {
    embed(text) { embedded.push(text); return [1]; },
  };
  await searchWorkstream({ workspaceRoot, provider, query: 'probe' });
  assert.ok(embedded.includes('probe'));
  for (const query of markers) {
    const hits = await searchWorkstream({ workspaceRoot, query });
    assert.deepEqual(hits, [], query);
    assert.ok(!embedded.some(text => text.toLowerCase().includes(query)), '嵌入模型收到 ' + query);
    assert.ok(!fs.readFileSync(cache, 'utf8').includes(query), '索引包含 ' + query);
  }
}

it('真实编号冲突和跨仓 Issue 引用在双向切源时隔离，歧义或未知引用不公开', async t => {
  const f = fixture(t);
  const { store, workspaceRoot } = f;
  const local = store.createTask({ title: 'local' });
  const second = store.createTask({ title: 'second' });
  store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'org', repo: 'repo', enabled: true } });
  const issue = (repo: string) => ({
    owner: 'org', repo, number: 1, url: 'https://github.com/org/' + repo + '/issues/1',
  });
  const remote = store.createTask({ title: 'remote', importedIssue: issue('repo') });
  const cross = store.createTask({ title: 'also remote', importedIssue: issue('other.repo') });
  const draft = store.createTask({ title: 'draft' });
  assert.equal(local.id, 'TASK-1');
  assert.equal(remote.id, 'GH-1');
  assert.equal(store.taskLabel(remote), local.id);
  assert.equal(cross.id, 'GH-org-other-repo-1');
  assert.equal(draft.id, 'DRAFT-1');

  const refs = [remote.id, '#1', 'ORG/Repo#1', cross.id, 'org/other.repo#1', issue('other.repo').url, draft.id];
  for (const ref of refs) {
    store.postThreadUpdate({ text: 'cloudpost ' + ref });
    store.updateLedger({ historyEntry: 'cloudledger ' + ref });
  }
  store.postThreadUpdate({ text: 'localpost ' + second.id });
  store.updateLedger({ current: 'localledger ' + second.id });
  for (const ref of ['TASK-1', 'GH-999', 'unknown/repo#1', '#999', 'DRAFT-999']) {
    store.postThreadUpdate({ text: 'unresolved ' + ref });
  }

  for (const taskSource of ['native', 'github_project', 'native'] as const) {
    const native = taskSource === 'native';
    store.saveState({ taskSource, githubProject: {
      ...store.getState().githubProject, enabled: !native,
      owner: native ? undefined : 'org', repo: native ? undefined : 'repo',
    } });
    await assertInvisible(f, ...(native ? ['cloudpost', 'cloudledger'] : ['localpost', 'localledger']), 'unresolved');
    for (const query of native ? ['localpost', 'localledger'] : ['cloudpost', 'cloudledger']) {
      const hits = await searchWorkstream({ workspaceRoot, query });
      assert.equal(hits.length, native ? 1 : refs.length);
      assert.ok(hits.every(hit => hit.taskSource === taskSource && hit.taskId));
    }
  }
});

it('仅附件指向隐藏任务也排除整组讨论，回复关联的产物按所有者隔离', async t => {
  const f = fixture(t);
  const { store, workspaceRoot } = f;
  store.createTask({ title: 'local' });
  store.createTask({ id: 'TASK-2', taskSource: 'github_project', title: 'remote',
    links: [{ document: { path: 'shared/reports' } }] });
  const root = store.postThreadUpdate({ text: 'planpost', attachments: ['tasks/TASK-2/plan.md'] });
  store.postThreadUpdate({ threadId: root.threadId, text: 'planreply' });
  const reply = store.postThreadUpdate({ text: 'reportpost' });
  store.postThreadUpdate({ threadId: reply.threadId, text: 'reportreply',
    attachments: ['document://shared/reports/file.md#result'] });
  fs.mkdirSync(path.join(store.sharedDir, 'reports'));
  fs.writeFileSync(path.join(store.sharedDir, 'reports/file.md'), 'reporttext');
  fs.writeFileSync(path.join(store.sharedDir, 'memo.txt'), 'memotext');
  store.addAttentionItem({ target: 'shared/memo.txt', note: 'memo', taskId: 'TASK-2' });
  store.postThreadUpdate({ text: 'memopost', attachments: ['.workstream/shared/memo.txt'] });
  store.postThreadUpdate({ text: 'nativepost', attachments: ['tasks/TASK-1/plan.md'] });
  store.postThreadUpdate({ text: 'mixedpost', attachments: ['tasks/TASK-1/plan.md', 'tasks/TASK-2/plan.md'] });
  store.postThreadUpdate({ text: 'unknownpost', attachments: ['tasks/unknown/plan.md'] });
  const remote = ['planpost', 'planreply', 'reportpost', 'reportreply', 'reporttext', 'memopost', 'memotext'];
  for (const taskSource of ['native', 'github_project', 'native'] as const) {
    store.saveState({ taskSource });
    const native = taskSource === 'native';
    await assertInvisible(f, ...(native ? remote : ['nativepost']), 'mixedpost', 'unknownpost');
    for (const query of native ? ['nativepost'] : remote) {
      const hits = await searchWorkstream({ workspaceRoot, query });
      assert.deepEqual(hits.map(h => [h.taskSource, h.taskId]), [[taskSource, native ? 'TASK-1' : 'TASK-2']], query);
    }
  }
});

it('同一产物连接的讨论继承归属，附件顺序和发帖顺序不改变隔离结果', async t => {
  const f = fixture(t);
  const { store, workspaceRoot } = f;
  store.createTask({ id: 'TASK-2', taskSource: 'github_project', title: 'remote' });
  fs.writeFileSync(path.join(store.sharedDir, 'linked.md'), 'linkedtext');
  fs.writeFileSync(path.join(store.sharedDir, 'note.md'), 'notetext TASK-2');
  store.postThreadUpdate({ text: 'earlypost', attachments: ['linked.md'] });
  store.postThreadUpdate({ text: 'latepost', attachments: ['shared/linked.md', 'tasks/TASK-2/plan.md'] });
  store.postThreadUpdate({ text: 'notepost', attachments: [path.join(store.sharedDir, 'note.md')] });
  const markers = ['earlypost', 'latepost', 'linkedtext', 'notetext', 'notepost'];
  await assertInvisible(f, ...markers);
  store.saveState({ taskSource: 'github_project' });
  for (const query of markers) {
    const hits = await searchWorkstream({ workspaceRoot, query });
    assert.deepEqual(hits.map(h => h.taskId), ['TASK-2'], query);
  }
});

for (const file of ['attention-requests.json', 'attention.json', 'pending-questions.json']) {
  it(file + ' 仅通过收件箱关联的主帖和回复随任务源切换，审批正文不入索引', async t => {
    const f = fixture(t);
    const { store, workspaceRoot, cache } = f;
    const local = store.createTask({ title: 'local' });
    const board = store.createTask({ taskSource: 'github_project', title: 'board' });
    const threads = [local, board].map((task, i) => {
      const marker = i ? 'cloud' : 'offline';
      const { threadId } = store.postThreadUpdate({ text: marker + 'post' });
      store.postThreadUpdate({ threadId, text: marker + 'reply' });
      return { taskId: task.id, threadId, markers: [marker + 'post', marker + 'reply'] };
    });
    // A previously public discussion must disappear even when its text hasn't changed.
    await searchWorkstream({ workspaceRoot, query: 'cloudpost' });
    assert.match(fs.readFileSync(cache, 'utf8'), /cloudpost/);
    for (const { taskId, threadId } of threads) {
      if (file === 'pending-questions.json') {
        store.queueQuestions({ taskId, threadId, questions: [{
          header: 'approvalheader', question: 'approvalbody', context: 'approvalcontext', options: ['approvaloption'],
        }] });
      } else {
        store.addAttentionItem({ taskId, threadId, note: 'approvalbody', target: 'shared/' + threadId + '.md' });
      }
    }
    if (file === 'attention.json') fs.renameSync(store.attentionPath, path.join(store.workstreamDir, file));

    for (const taskSource of ['native', 'github_project', 'native'] as const) {
      store.saveState({ taskSource });
      const [visible, hidden] = taskSource === 'native' ? threads : [...threads].reverse();
      await assertInvisible(f, ...hidden.markers, 'approvalbody', 'approvalcontext', 'approvalheader', 'approvaloption');
      for (const query of visible.markers) {
        const hits = await searchWorkstream({ workspaceRoot, query });
        assert.deepEqual(hits.map(h => [h.taskSource, h.taskId]), [[taskSource, visible.taskId]]);
      }
    }
  });
}

it('收件箱跨来源关联排除整个讨论，已处理的记录仍保留归属', async t => {
  const f = fixture(t);
  const { store, workspaceRoot } = f;
  const local = store.createTask({ title: 'local' });
  const board = store.createTask({ taskSource: 'github_project', title: 'board' });
  const { threadId } = store.postThreadUpdate({ text: 'mixedroot' });
  store.postThreadUpdate({ threadId, text: 'mixedreply' });
  const attention = store.addAttentionItem({ threadId, taskId: local.id, note: 'reviewnote', target: 'report.md' });
  store.dismissAttentionItem(attention.id);
  const question = store.queueQuestions({ threadId, taskId: board.id, questions: [{
    header: 'reviewheader', question: 'reviewdecision', context: 'reviewcontext', options: ['reviewanswer'],
  }] });
  store.answerQuestionSet(question.id, [{ header: 'reviewheader', question: 'reviewdecision', answer: 'reviewanswer' }]);
  const publicPost = store.postThreadUpdate({ text: 'publicpost' });
  store.addAttentionItem({ threadId: publicPost.threadId, note: 'reviewnote', target: 'other.md' });
  for (const taskSource of ['native', 'github_project'] as const) {
    store.saveState({ taskSource });
    await assertInvisible(f, 'mixedroot', 'mixedreply', 'reviewnote', 'reviewdecision', 'reviewanswer');
    const hits = await searchWorkstream({ workspaceRoot, query: 'publicpost' });
    assert.deepEqual(hits.map(hit => hit.taskSource), ['shared']);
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
