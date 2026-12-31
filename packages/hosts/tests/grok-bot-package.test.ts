import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HOST_REGISTRY } from '../../core/server/host-types.js';
import type { WorkstreamBrief } from '../../core/server/types.js';

const root = path.resolve(import.meta.dirname, '..');
const plugin = path.join(root, 'grok-bot');
const builder = path.join(root, 'scripts/build-grok-bot-package.mjs');
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const { name, version, author, repository } = json(path.join(root, 'plugin.json'));

it('Grok Bot 清单、编排手册和单服务桌面连接器一致', () => {
  const manifest = json(path.join(root, HOST_REGISTRY['grok-bot'].installEntry));
  assert.deepEqual(manifest, {
    name, version, displayName: 'Workstream', description: manifest.description, author, repository,
    entry: './mcp/server.mjs', skill: './skills/workstream/SKILL.md',
  });
  assert.match(manifest.description, /Grok Bot/);
  const skill = fs.readFileSync(path.join(plugin, manifest.skill), 'utf8');
  assert.match(skill, /^---\nname: workstream\ndescription: .+\n---/);
  for (const term of ['select_project', 'workspaceRoot', '绝对路径', 'running', 'pending', '隐藏源',
    '复核', 'take_over_workstream', '用户确认', 'nativeProvider: null', 'invoke_subagent', 'Grok CLI',
    'wait', 'watch-worker.mjs', '--timeout-sec 30', '退出码 2', '退出码 0', '侧栏', '语言镜像']) {
    assert.ok(skill.includes(term), term);
  }
  const output = execFileSync(process.execPath, [builder, '--print-connector-json'], {
    cwd: '/tmp', env: { GH_TOKEN: 'test-secret', PLUGIN_ROOT: 'test-placeholder' }, encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(output), { mcpServers: { workstream: {
    type: 'stdio', executionTarget: 'desktop', command: process.execPath,
    args: [path.join(plugin, manifest.entry)], startupTimeoutSec: 20,
  } } });
  assert.doesNotMatch(output, /test-secret|test-placeholder|\$\{|<[^>]+>/);
});

it('入口仅在导入期间设置宿主及界面工具开关，保留显式开关值', t => {
  const cwd = fs.mkdtempSync('/tmp/ws-grok-entry-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.cpSync(path.join(plugin, 'mcp'), path.join(cwd, 'mcp'), { recursive: true });
  const server = path.join(cwd, 'runtime/dist/server');
  fs.mkdirSync(server, { recursive: true });
  fs.writeFileSync(path.join(server, 'index.js'),
    'console.log(process.env.WORKSTREAM_HOST, process.env.WORKSTREAM_EXPOSE_APP_TOOLS)');
  const probe = `await import('./mcp/server.mjs');
    console.log('WORKSTREAM_HOST' in process.env, 'WORKSTREAM_EXPOSE_APP_TOOLS' in process.env);`;
  for (const value of [undefined, '1']) {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd, encoding: 'utf8', env: { WORKSTREAM_HOST: 'codex', WORKSTREAM_EXPOSE_APP_TOOLS: value },
    });
    assert.equal(output, `grok-bot ${value ?? '0'}\nfalse false\n`);
  }
});

it('完整包移至 /tmp 后，在桌面守护进程受限环境中离线选仓、创建任务和运行 watcher', async t => {
  const home = fs.realpathSync(fs.mkdtempSync('/tmp/ws-grok-bot-'));
  const stage = path.join(home, 'stage');
  const copy = path.join(home, 'Grok Bot', 'grok-bot');
  const cwd = path.join(home, 'desktop-mcp-scratch');
  const env = { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: home, USER: 'tester', NODE_DISABLE_COMPILE_CACHE: '1' };
  const client = new Client({ name: 'grok-bot-package', version });
  t.after(async () => {
    await client.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(cwd);
  fs.cpSync(plugin, stage, { recursive: true, filter: file => file !== path.join(plugin, 'runtime') });
  const options = { cwd, env, timeout: 5000, encoding: 'utf8' } as const;
  const entry = path.join(stage, 'mcp/server.mjs');
  const skipped = spawnSync(process.execPath, [entry], {
    ...options, env: { ...env, WORKSTREAM_WORKER_ID: 'wrk_test' },
  });
  assert.equal(skipped.status, 0);
  assert.equal(skipped.stdout + skipped.stderr, '');
  const missing = spawnSync(process.execPath, [entry], options);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Run "pnpm build:grok-bot"/);

  execFileSync(process.execPath, [builder, '--out', path.join(stage, 'runtime')], { cwd });
  fs.cpSync(stage, copy, { recursive: true, verbatimSymlinks: true });
  fs.rmSync(stage, { recursive: true });
  for (const item of fs.readdirSync(copy, { recursive: true, withFileTypes: true })) {
    assert.ok(!item.isSymbolicLink(), item.name);
  }
  const runtime = path.join(copy, 'runtime');
  assert.deepEqual(json(path.join(runtime, 'package.json')), { name, version, type: 'module' });
  assert.deepEqual(fs.readdirSync(path.join(runtime, 'dist/ui')), ['index.html']);
  const size = fs.statSync(path.join(runtime, 'dist/ui/index.html')).size;
  assert.ok(size > 0 && size < 1024 * 1024);
  assert.ok(fs.existsSync(path.join(runtime, 'node_modules/@modelcontextprotocol/sdk/package.json')));

  // SDK 会额外继承 LOGNAME、SHELL、TERM。用 env -i 保证 Node 仅收到守护进程白名单。
  await client.connect(new StdioClientTransport({
    cwd, command: '/usr/bin/env',
    args: ['-i', ...Object.entries(env).map(([key, value]) => key + '=' + value),
      process.execPath, path.join(copy, 'mcp/server.mjs')],
  }));
  assert.equal(client.getServerVersion()?.version, version);
  const { tools } = await client.listTools();
  assert.ok(!tools.some(tool => tool.name.startsWith('app_')));
  assert.doesNotMatch(JSON.stringify(tools), /com\.google\.antigravity\/|openai\//);
  async function call(name: string, args = {}) {
    assert.ok(tools.some(tool => tool.name === name), name);
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.ok(result.structuredContent);
    return result.structuredContent as Record<string, unknown>;
  }
  const open = async (args = {}) => await call('open_workstream', args) as unknown as WorkstreamBrief;
  const empty = await open();
  assert.equal(empty.host, 'grok-bot');
  assert.equal(empty.state.workspaceRoot, '');
  assert.equal(empty.pickerState?.selectedWorkspaceRoot, null);
  assert.ok(!fs.existsSync(path.join(cwd, '.workstream')));

  const repoA = path.join(home, 'A'), repoB = path.join(home, 'B');
  for (const repo of [repoA, repoB]) execFileSync('git', ['init', '-q', repo], options);
  assert.equal((await call('select_project', { workspaceRoot: repoA })).workspaceRoot, repoA);
  const selected = await open();
  assert.equal(selected.state.initialized, false);
  assert.equal(selected.state.workspaceRoot, repoA);
  assert.equal(selected.board.totalTasks, 0);
  assert.ok(!('detectedClis' in selected));
  assert.ok(!fs.existsSync(path.join(repoA, '.workstream')));
  const opened = await open({ workspaceRoot: repoA });
  assert.equal(opened.state.workspaceRoot, repoA);
  assert.equal(opened.board.totalTasks, 0);
  assert.ok(!('detectedClis' in opened) && !('tasks' in opened));
  const created = await call('create_task', { workspaceRoot: repoA, title: '离线任务' });
  assert.ok(typeof created.planPath === 'string');
  assert.ok(created.planPath.startsWith(path.join(repoA, '.workstream') + path.sep));
  assert.ok(fs.existsSync(created.planPath));
  assert.equal((await call('select_project', { workspaceRoot: repoB })).workspaceRoot, repoB);
  assert.equal((await call('disconnect_project')).workspaceRoot, null);
  assert.equal((await open()).state.workspaceRoot, '');
  assert.ok(!fs.existsSync(path.join(cwd, '.workstream')));
  assert.ok(!fs.existsSync(path.join(repoB, '.workstream')));

  const watcher = path.join(runtime, 'scripts/watch-worker.mjs');
  execFileSync(process.execPath, ['--check', watcher], options);
  const run = path.join(repoA, '.workstream/runs/wrk_test');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'meta.json'), JSON.stringify({
    workerId: 'wrk_test', taskId: 'TASK-1', status: 'completed',
  }));
  const watched = execFileSync(process.execPath, [
    watcher, 'wrk_test', '--workspace', repoA, '--timeout-sec', '30',
  ], options);
  assert.match(watched, /STATUS=completed/);
});
