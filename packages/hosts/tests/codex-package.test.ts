import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { WorkstreamSnapshot } from '../../core/server/types.js';
import { HOST_REGISTRY } from '../../core/server/host-types.js';

const root = path.resolve(import.meta.dirname, '..');
const plugin = path.join(root, 'codex/harness-workstream');
const read = (file: string) => fs.readFileSync(path.resolve(plugin, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));
const name = 'harness-workstream';
const version = '0.1.0';
const schema = 'https://agent-plugins.org/schemas/1.0.0/';

it('Codex 独立清单符合 Agent Plugins 1.0，不向其他宿主注册入口', () => {
  assert.equal(HOST_REGISTRY.codex.installEntry, 'codex/harness-workstream/plugin.json');
  for (const file of ['.mcp.json', 'hooks/hooks.json']) assert.ok(!fs.existsSync(path.join(root, file)));
  assert.deepEqual(json('../.agents/plugins/marketplace.json'), {
    name: 'workstream-local', interface: { displayName: 'Workstream · 本机插件' },
    plugins: [{
      name, source: { source: 'local', path: './harness-workstream' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Developer Tools',
    }],
  });
  const manifest = json('plugin.json');
  assert.equal(manifest.$schema, schema + 'plugin.schema.json');
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  for (const key of ['skills', 'mcpServers', 'apps', 'interface']) assert.ok(!(key in manifest));
  const ext = manifest.extensions['com.openai'];
  assert.equal(ext.hooks, './hooks/hooks.json');
  const { shortDescription, longDescription, defaultPrompt, ...identity } = ext.interface;
  for (const value of [shortDescription, longDescription, defaultPrompt]) assert.match(value, /\S/);
  assert.deepEqual(identity, {
    displayName: 'Workstream', developerName: 'iceginqxf-rgb', category: 'Developer Tools',
    capabilities: ['Interactive'], brandColor: '#18181B', logo: './assets/logo.svg', composerIcon: './assets/logo.svg',
  });
  assert.equal(read(identity.logo), read('../../assets/logo.svg'));
  assert.deepEqual(json('mcp.json'), {
    $schema: schema + 'mcp.schema.json',
    mcpServers: { workstream: {
      type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/mcp/server.mjs'], cwd: '${PLUGIN_ROOT}',
    } },
  });
  const { hooks } = json(ext.hooks);
  assert.deepEqual(Object.keys(hooks).sort(), ['PreToolUse', 'SessionStart', 'Stop']);
  for (const event of Object.keys(hooks)) {
    assert.deepEqual(hooks[event], [{ hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/hooks/adapter.mjs"' }] }]);
  }
  const skill = read('skills/workstream/SKILL.md');
  assert.match(skill, /^---\nname: workstream\ndescription: .+\n---/);
  for (const term of ['workspaceRoot', 'open_workstream', 'take_over_workstream', 'nativeProvider: null',
    'invoke_subagent', 'watch-worker.mjs', 'delegationMode', '语言']) assert.ok(skill.includes(term), term);
  const yaml = read('skills/workstream/agents/openai.yaml');
  assert.match(yaml, /^interface:\n  display_name: .+\n  short_description: .+\n  default_prompt: .+$/m);
  assert.match(yaml, /^policy:\n  allow_implicit_invocation: true$/m);
});

it('离线复制到 /tmp 后从插件缓存启动 MCP 和 Hook', async t => {
  const home = fs.realpathSync(fs.mkdtempSync('/tmp/ws-codex-'));
  const stage = path.join(home, 'stage');
  const cwd = path.join(home, '.codex/plugins/cache/workstream-local', name, version);
  const workspaceRoot = path.join(home, 'project');
  const data = path.join(home, 'data');
  const env = { HOME: home, WORKSTREAM_DATA_DIR: data, PATH: '/usr/bin:/bin' };
  const client = new Client({ name: 'codex-package', version });
  t.after(async () => {
    await client.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  fs.cpSync(plugin, stage, { recursive: true, filter: file => file !== path.join(plugin, 'runtime') });
  const missing = spawnSync(process.execPath, ['mcp/server.mjs'], { cwd: stage, env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Run "pnpm build:codex"/);
  const skipped = spawnSync(process.execPath, ['mcp/server.mjs'], {
    cwd: stage, env: { ...env, WORKSTREAM_WORKER_ID: 'wrk_test' }, timeout: 3000,
  });
  assert.equal(skipped.status, 0);
  execFileSync(process.execPath, ['scripts/build-codex-package.mjs', '--out', path.join(stage, 'runtime')], { cwd: root });
  fs.cpSync(stage, cwd, { recursive: true, verbatimSymlinks: true });
  fs.rmSync(stage, { recursive: true });
  const runtime = path.join(cwd, 'runtime');
  for (const item of fs.readdirSync(cwd, { recursive: true, withFileTypes: true })) {
    assert.ok(!item.isSymbolicLink(), item.name);
    if (path.basename(item.parentPath) === 'node_modules') {
      assert.ok(!['react', 'react-dom', 'marked', 'vite', 'typescript', 'tsx', '.pnpm'].includes(item.name), item.name);
    }
  }
  assert.deepEqual(json(path.join(runtime, 'package.json')), { name, version, type: 'module' });
  for (const file of ['dist/server/workspace-guard.js', 'dist/server/workers/worker-host.js',
    'dist/server/workers/worker-relay.js', 'scripts/watch-worker.mjs']) assert.ok(fs.existsSync(path.join(runtime, file)), file);
  for (const dependency of ['@modelcontextprotocol/sdk', '@modelcontextprotocol/ext-apps', 'zod', 'smol-toml']) {
    assert.deepEqual(json(path.join(runtime, 'node_modules', dependency, 'package.json')),
      json(path.join(root, '../core/node_modules', dependency, 'package.json')));
  }
  assert.deepEqual(fs.readdirSync(path.join(runtime, 'dist/ui')), ['index.html']);

  const worker = spawnSync(process.execPath, ['mcp/server.mjs'], {
    cwd, env: { ...env, WORKSTREAM_WORKER_ID: 'wrk_test' }, encoding: 'utf8', timeout: 3000,
  });
  assert.equal(worker.status, 0);
  assert.equal(worker.stdout + worker.stderr, '');

  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['mcp/server.mjs'], cwd, env }));
  assert.equal(client.getServerVersion()?.version, version);
  const open = (await client.listTools()).tools.find(tool => tool.name === 'open_workstream');
  assert.ok(open);
  assert.deepEqual(open._meta?.['openai/ui'], { entrypoints: [{ type: 'thread' }] });
  const [resource] = (await client.listResources()).resources;
  assert.equal(resource.uri, 'ui://workstream/app.html');
  assert.deepEqual(open._meta?.ui, { resourceUri: resource.uri });
  const [content] = (await client.readResource({ uri: resource.uri })).contents;
  assert.ok('text' in content);
  assert.equal(content.mimeType, 'text/html;profile=mcp-app');
  assert.match(content.text, /<html data-workstream-host="codex"/);
  assert.ok(Buffer.byteLength(content.text) < 1024 * 1024);
  for (const meta of [resource._meta, content._meta]) {
    assert.equal(meta?.['openai/widgetShowCodexWidgetInline'], true);
    assert.deepEqual(meta?.ui, { prefersBorder: false });
  }
  assert.doesNotMatch(JSON.stringify([open._meta, resource._meta, content._meta]), /com\.google\.antigravity/);

  const session = 'codex-test';
  const activate = (dir: string) => client.callTool({
    name: open.name, arguments: { workspaceRoot: dir, orchestratorConversationId: session },
  });
  for (const dir of [cwd, '.']) {
    const denied = await activate(dir);
    assert.match(JSON.stringify(denied.content), /插件缓存目录.*真实仓库路径.*workspaceRoot/);
    assert.equal((denied.structuredContent as WorkstreamSnapshot).workspaceBlockedReason, 'non_project_dir');
    assert.ok(!fs.existsSync(path.join(cwd, '.workstream')));
  }

  execFileSync('git', ['init', '-q', workspaceRoot], { env });
  function hook(event: string, fields = {}) {
    const input = JSON.stringify({ hook_event_name: event, session_id: session, cwd: workspaceRoot, ...fields });
    return JSON.parse(execFileSync(process.execPath, ['hooks/adapter.mjs'], { cwd, env, input, encoding: 'utf8' }));
  }
  assert.equal(execFileSync(process.execPath, ['hooks/adapter.mjs'], { cwd, env, input: '{', encoding: 'utf8' }), '{}');
  assert.deepEqual(hook('SessionStart', { source: 'startup' }), {});
  const context = json(path.join(data, 'active-context.json'));
  assert.equal(context.conversationId, session);
  assert.equal(context.workspaceRoot, workspaceRoot);
  const edit = { tool_name: 'write_file', tool_input: { path: 'src.ts' } };
  assert.deepEqual(hook('PreToolUse', edit), {});
  const opened = await activate(workspaceRoot);
  assert.notEqual(opened.isError, true);
  assert.equal((opened.structuredContent as WorkstreamSnapshot).host, 'codex');
  const workstream = path.join(workspaceRoot, '.workstream');
  // 打开项目时沿用全局模板，首次保存项目设置时才写入宿主配置。
  const saved = await client.callTool({
    name: 'app_update_worker_profile', arguments: { workspaceRoot, delegationMode: 'balanced' },
  });
  assert.notEqual(saved.isError, true);
  assert.equal(json(path.join(workstream, HOST_REGISTRY.codex.profilesFile)).delegationMode, 'balanced');
  assert.equal(json(path.join(workstream, 'state.json')).orchestratorHost, 'codex');
  assert.deepEqual(hook('PreToolUse', { ...edit, tool_input: { path: '.workstream/plan.md' } }), {});
  assert.deepEqual(hook('PreToolUse', { ...edit, session_id: 'other' }), {});
  assert.deepEqual(hook('PreToolUse', { ...edit, tool_target_is_remote: true }), {});
  const plan = '*** Add File: .workstream/plan.md\n+计划';
  const source = '*** Update File: src.ts\n@@\n-old\n+new';
  const patch = (...changes: string[]) => ['*** Begin Patch', ...changes, '*** End Patch'].join('\n');
  const applyPatch = (command: string) => ({ tool_name: 'apply_patch', tool_input: { command } });
  assert.deepEqual(hook('PreToolUse', applyPatch(patch(plan))), {});
  assert.deepEqual(hook('PreToolUse', { ...applyPatch(patch(source)), session_id: 'other' }), {});
  assert.deepEqual(hook('PreToolUse', { ...edit, tool_input: { path: '../artifact.md' } }), {});
  for (const args of [
    edit,
    applyPatch(patch(source)),
    applyPatch(patch(plan, source)),
    applyPatch(patch(plan, '*** Add File: ../artifact.md\n+内容')),
    applyPatch(patch('*** Delete File: src.ts')),
    applyPatch(patch('*** Update File: .workstream/plan.md\n*** Move to: src.ts\n@@\n-old\n+new')),
    { tool_name: 'apply_patch', tool_input: { command: patch(source), patch: patch(plan) } },
    { tool_name: 'apply_patch', tool_input: { patch: patch(plan, source) } },
  ]) {
    const output = hook('PreToolUse', args).hookSpecificOutput;
    assert.equal(output?.permissionDecision, 'deny', JSON.stringify(args));
    assert.equal(output.hookEventName, 'PreToolUse');
    assert.match(output.permissionDecisionReason, /spawn_worker/);
  }
  const run = path.join(workstream, 'runs/wrk_test');
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'meta.json'), JSON.stringify({ workerId: 'wrk_test', taskId: 'TASK-1', status: 'completed' }));
  const watched = execFileSync(process.execPath, ['runtime/scripts/watch-worker.mjs', 'wrk_test', '--workspace', workspaceRoot],
    { cwd, env, encoding: 'utf8', timeout: 5000 });
  assert.match(watched, /STATUS=completed/);
  assert.deepEqual(hook('Stop', { stop_hook_active: true }), {});
  const stop = hook('Stop', { stop_hook_active: false });
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /wrk_test/);
});
