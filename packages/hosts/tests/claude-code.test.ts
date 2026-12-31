import './fixtures/claude-data-dir.js';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { projectRoot } from '../../core/server/project-root.js';
import { claimOnOpen, requireOrchestrator, takeOver } from '../../core/server/orchestrator.js';
import { adoptIssueIds } from '../../core/server/renumber.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { TaskBrief, TaskRecord, WorkerRunMeta } from '../../core/server/types.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
const manifest = readJson('.claude-plugin/plugin.json');
const SESSION = 'session-orch';
const needsBuild = fs.existsSync(path.join(repoRoot, '../core/dist/index.js')) ? false : 'run pnpm build:server first';

interface HookHandler { type: string; command: string; args: string[]; timeout: number }
const hooks: Record<string, Array<{ matcher?: string; hooks: HookHandler[] }>> = readJson(manifest.hooks).hooks;

function setup(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-claude-')));
  // What still writes there must end first. If the removal throws, later cleanup does not run.
  const stops: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    await Promise.all(stops.map((stop) => stop()));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
  });
  const project = path.join(tmp, 'project');
  const dataDir = path.join(tmp, 'data');
  const home = path.join(tmp, 'home');
  for (const dir of [project, home]) fs.mkdirSync(dir);
  // Drop marks inherited from a session or worker that runs this suite.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(CLAUDE|WORKSTREAM_|PLUGIN_)/.test(key))
  ) as Record<string, string>;
  Object.assign(env, {
    HOME: home,
    CLAUDE_PLUGIN_ROOT: repoRoot,
    CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_PROJECT_DIR: project,
  });
  return { tmp, project, dataDir, home, env, stops };
}

/** Resolves the placeholders that Claude Code substitutes in a plugin's configuration. */
const expand = (value: string, env: Record<string, string>) =>
  value.replace(/\$\{(CLAUDE_\w+)\}/g, (_, name: string) => {
    assert.ok(env[name], `Unknown placeholder ${name}`);
    return env[name];
  });

function activate(project: string, dataDir: string) {
  const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
  store.initializeProject();
  store.saveState({ active: true, orchestratorConversationId: SESSION });
  return store;
}

/** Runs the handler that hooks.json registers, the way Claude Code would. */
function fire(env: Record<string, string>, event: string, payload: Record<string, unknown> = {}) {
  const entry = hooks[event].find(({ matcher }) => !matcher || new RegExp(`^(${matcher})$`).test(String(payload.tool_name)));
  assert.ok(entry, `No ${event} hook for ${payload.tool_name}`);
  const [handler] = entry.hooks;
  const result = spawnSync(handler.command, handler.args.map((arg) => expand(arg, env)), {
    input: JSON.stringify({ session_id: SESSION, cwd: env.CLAUDE_PROJECT_DIR, hook_event_name: event, ...payload }),
    encoding: 'utf8',
    env,
    timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** The project as a repository with one commit, and a session worktree of it elsewhere. */
function addWorktree(tmp: string, project: string) {
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-C', project, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  fs.mkdirSync(path.join(project, 'src'));
  fs.writeFileSync(path.join(project, 'src/a.ts'), '');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'init');
  const worktree = path.join(tmp, 'session-worktree');
  git('worktree', 'add', '-q', '-b', 'session', worktree);
  return worktree;
}

function writeWorker(project: string, status: string) {
  const dir = path.join(project, '.workstream', 'runs', 'wrk_a');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ workerId: 'wrk_a', taskId: 'TASK-1', status }));
}

describe('Claude Code plugin files', () => {
  it('shares the name and version of the Antigravity plugin', () => {
    const antigravity = readJson('plugin.json');
    assert.equal(manifest.name, antigravity.name);
    assert.equal(manifest.version, antigravity.version);
    const marketplace = readJson('.claude-plugin/marketplace.json');
    assert.deepEqual(marketplace.plugins.map((p: { name: string; source: string }) => [p.name, p.source]), [[manifest.name, './']]);
  });

  it('keeps each host away from the other host\'s configuration', () => {
    // Claude Code scans these by default, and a root .mcp.json would also load in sessions on this repository.
    for (const file of ['.mcp.json', 'hooks/hooks.json']) assert.equal(fs.existsSync(path.join(repoRoot, file)), false, file);
    for (const file of ['plugin.json', 'hooks.json', 'mcp_config.json']) {
      assert.doesNotMatch(fs.readFileSync(path.join(repoRoot, file), 'utf8'), /claude-code\/|CLAUDE_/, file);
    }
  });
});

describe('Claude Code project', () => {
  it('takes a session worktree for its main checkout, folder by folder', (t) => {
    const { tmp, project } = setup(t);
    const worktree = addWorktree(tmp, project);
    fs.mkdirSync(path.join(worktree, 'only-here'));
    assert.deepEqual(
      [project, path.join(project, 'src'), worktree, path.join(worktree, 'src'), path.join(worktree, 'only-here'), tmp].map(projectRoot),
      [project, path.join(project, 'src'), project, path.join(project, 'src'), project, tmp]
    );
  });

  it('keeps a worktree that has a workstream of its own, but not a copied one', (t) => {
    const { tmp, project, dataDir } = setup(t);
    const worktree = addWorktree(tmp, project);
    activate(project, dataDir);
    fs.cpSync(path.join(project, '.workstream'), path.join(worktree, '.workstream'), { recursive: true });
    assert.equal(projectRoot(worktree), project);
    activate(worktree, dataDir);
    assert.equal(projectRoot(worktree), worktree);
  });

  it('leaves a submodule alone', (t) => {
    const { tmp } = setup(t);
    const module = path.join(tmp, 'module');
    fs.mkdirSync(module);
    fs.writeFileSync(path.join(module, '.git'), 'gitdir: ../.git/modules/module\n');
    assert.equal(projectRoot(module), module);
  });
});

describe('Claude Code hooks', () => {
  const edit = (tool: string, file: string) => ({
    tool_name: tool,
    tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file },
  });

  it('stays silent in sessions that run no workstream', (t) => {
    const { project, env } = setup(t);
    for (const [event, payload] of [
      ['SessionStart', { source: 'startup' }],
      ['UserPromptSubmit', { prompt: 'hi' }],
      ['PreToolUse', edit('Write', path.join(project, 'a.ts'))],
      ['Stop', { stop_hook_active: false }],
    ] as const) assert.deepEqual(fire(env, event, payload), {}, event);
  });

  it('stands down while Antigravity orchestrates the project', (t) => {
    const { project, dataDir, env } = setup(t);
    const store = activate(project, dataDir);
    writeWorker(project, 'completed');
    const file = path.join(store.workstreamDir, 'state.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), orchestratorHost: 'antigravity' }));
    assert.deepEqual(fire(env, 'PreToolUse', edit('Write', path.join(project, 'src/a.ts'))), {});
    assert.deepEqual(fire(env, 'Stop', { stop_hook_active: false }), {});
  });

  it('denies Orchestrator edits to source files with every edit tool', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
      const { hookSpecificOutput: output } = fire(env, 'PreToolUse', edit(tool, path.join(project, 'src/a.ts')));
      assert.equal(output.hookEventName, 'PreToolUse');
      assert.equal(output.permissionDecision, 'deny', tool);
      assert.match(output.permissionDecisionReason, /spawn_worker/);
    }
    assert.deepEqual(fire(env, 'PreToolUse', edit('Write', path.join(project, '.workstream/tasks/TASK-1/plan.md'))), {});
  });

  it('does not guard subagents, other sessions or claude workers', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    writeWorker(project, 'failed');
    const source = edit('Write', path.join(project, 'src/a.ts'));
    assert.deepEqual(fire(env, 'PreToolUse', { ...source, agent_id: 'agent-1' }), {});
    assert.deepEqual(fire(env, 'PreToolUse', { ...source, session_id: 'other' }), {});
    const worker = { ...env, WORKSTREAM_WORKER_ID: 'wrk_a' };
    assert.deepEqual(fire(worker, 'PreToolUse', source), {});
    assert.deepEqual(fire(worker, 'Stop', { stop_hook_active: false }), {});
    fire(worker, 'SessionStart', { source: 'startup' });
    assert.equal(fs.existsSync(path.join(dataDir, 'active-context.json')), false);
  });

  it('continues the turn once for a finished worker that nobody reviewed', (t) => {
    const { project, dataDir, env } = setup(t);
    activate(project, dataDir);
    writeWorker(project, 'running');
    assert.deepEqual(fire(env, 'Stop', { stop_hook_active: false }), {});
    writeWorker(project, 'completed');
    const result = fire(env, 'Stop', { stop_hook_active: false });
    assert.equal(result.decision, 'block');
    assert.match(result.reason, /wrk_a \(TASK-1: completed\)/);
    assert.deepEqual(fire(env, 'Stop', { stop_hook_active: true }), {});
    assert.deepEqual(fire(env, 'Stop'), {});
  });

  it('records the project and adds the mode reminder to the next prompt', (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    const store = activate(project, dataDir);
    store.updateProfiles({ delegationMode: 'balanced' });
    // cwd follows Claude, for example into a session worktree.
    const cwd = path.join(tmp, 'elsewhere');
    fs.mkdirSync(cwd);
    assert.deepEqual(fire(env, 'SessionStart', { source: 'startup', cwd }), {});
    const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
    assert.deepEqual([context.workspaceRoot, context.conversationId], [project, SESSION]);

    const { hookSpecificOutput: output } = fire(env, 'UserPromptSubmit', { prompt: 'go', cwd });
    assert.equal(output.hookEventName, 'UserPromptSubmit');
    assert.match(output.additionalContext, /^Workstream Orchestration Mode: balanced\./);
    assert.deepEqual(fire(env, 'UserPromptSubmit', { prompt: 'again', cwd }), {});
  });

  it('follows the project from a session worktree, and guards the worktree too', { skip: needsBuild }, (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    const worktree = addWorktree(tmp, project);
    activate(project, dataDir);
    // Desktop names the main checkout as the project, `claude --worktree` the worktree.
    for (const CLAUDE_PROJECT_DIR of [project, worktree]) {
      const session = { ...env, CLAUDE_PROJECT_DIR };
      fs.rmSync(path.join(dataDir, 'active-context.json'), { force: true });
      fire(session, 'SessionStart', { source: 'startup', cwd: worktree });
      const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
      assert.equal(context.workspaceRoot, project);
      for (const root of [project, worktree]) {
        const { hookSpecificOutput: output } = fire(session, 'PreToolUse', { ...edit('Edit', path.join(root, 'src/a.ts')), cwd: worktree });
        assert.equal(output?.permissionDecision, 'deny', `${root} from ${CLAUDE_PROJECT_DIR}`);
      }
      assert.deepEqual(fire(session, 'PreToolUse', { ...edit('Write', path.join(tmp, 'notes.md')), cwd: worktree }), {});
    }
  });

  it('fails open on input it cannot read', (t) => {
    const { env } = setup(t);
    for (const input of ['', 'not json', '[]', '{"hook_event_name":"Unknown"}']) {
      const result = spawnSync('node', [path.join(repoRoot, 'claude-code/hook.mjs')], { input, encoding: 'utf8', env });
      assert.deepEqual([result.status, result.stdout], [0, '{}'], input);
    }
  });
});

async function until(what: string, done: () => boolean) {
  for (const end = Date.now() + 15_000; !done(); await new Promise((resolve) => setTimeout(resolve, 50))) {
    assert.ok(Date.now() < end, `Timed out: ${what}`);
  }
}

describe('Claude Code MCP server', { skip: needsBuild }, () => {
  const config = manifest.mcpServers.workstream as { command: string; args: string[]; env: Record<string, string> };
  const launch = (env: Record<string, string>) => ({
    command: config.command,
    args: config.args.map((arg) => expand(arg, env)),
    env: { ...env, ...Object.fromEntries(Object.entries(config.env).map(([key, value]) => [key, expand(value, env)])) },
  });

  /** One Claude Code session: a server of its own, in a data folder that all sessions share. */
  async function session(t: TestContext, env: Record<string, string>, project: string, capabilities = {}) {
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities });
    await client.connect(new StdioClientTransport({ ...launch({ ...env, CLAUDE_PROJECT_DIR: project }), cwd: env.HOME }));
    t.after(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      assert.notEqual(res.isError, true, JSON.stringify(res.content));
      return res.structuredContent as any;
    };
    const titles = async () => (await call('app_get_snapshot')).tasks.map((task: { title: string }) => task.title);
    return { client, call, titles, tools: async () => (await client.listTools()).tools, close: () => client.close() };
  }

  it('keeps sessions in different projects apart', async (t) => {
    const { tmp, project, env } = setup(t);
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    const a = await session(t, env, project);
    const b = await session(t, env, other);
    await a.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: 'a' });
    await b.call('open_workstream', { workspaceRoot: other, orchestratorConversationId: 'b' });
    // Now the shared active-context.json names b's project.
    await a.call('create_task', { title: 'For a' });
    await b.call('create_task', { title: 'For b' });
    await a.call('create_task', { title: 'Also for a', workspaceRoot: project });
    await b.call('create_task', { title: 'Also for b' });
    await a.call('app_update_worker_profile', { delegationMode: 'extreme', workspaceRoot: project });

    assert.deepEqual((await a.titles()).sort(), ['Also for a', 'For a']);
    assert.deepEqual((await b.titles()).sort(), ['Also for b', 'For b']);
    const [ofA, ofB] = [await a.call('app_get_snapshot'), await b.call('app_get_snapshot')];
    assert.deepEqual([ofA.state.workspaceRoot, ofB.state.workspaceRoot], [project, other]);
    assert.deepEqual([ofA.profiles.delegationMode, ofB.profiles.delegationMode], ['extreme', 'default']);
    assert.equal(ofB.requiresProjectConfirmation, undefined, 'The project is certain, so Settings is open');
  });

  it('offers the web page to Antigravity only', async (t) => {
    const { project, env } = setup(t);
    const inClaude = await session(t, env, project);
    const tools = await inClaude.tools();
    assert.ok(tools.some(({ name }) => name === 'open_workstream'));
    assert.deepEqual(tools.filter(({ name, _meta }) => ['workstream', 'app_read_file'].includes(name) || (_meta?.ui as any)?.resourceUri), []);
    assert.equal(inClaude.client.getServerCapabilities()?.resources, undefined);

    const { WORKSTREAM_PROJECT_DIR: _, ...own } = env;
    const { command, args } = readJson('mcp_config.json').mcpServers.workstream;
    const antigravity = new Client({ name: 'antigravity', version: '0.0.0' }, { capabilities: {} });
    await antigravity.connect(new StdioClientTransport({ command, args: args.map((arg: string) => arg.replace('${PLUGIN_ROOT}', repoRoot)), env: own, cwd: project }));
    t.after(() => antigravity.close());
    const open = (await antigravity.listTools()).tools.find(({ name }) => name === 'open_workstream')!;
    const { resourceUri } = open._meta!.ui as { resourceUri: string };
    assert.ok(open._meta!['com.google.antigravity/ui']);
    const [content] = (await antigravity.readResource({ uri: resourceUri })).contents as { text: string }[];
    assert.match(content!.text, /<html /);
    assert.equal(content!.text, fs.readFileSync(path.join(repoRoot, '../ui/dist/index.html'), 'utf8'));
  });

  it('shows a new session the project as another session left it', async (t) => {
    const { project, env } = setup(t);
    const first = await session(t, env, project);
    await first.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: 'first' });
    await first.call('create_task', { title: 'Shared' });
    await first.call('app_update_worker_profile', { delegationMode: 'balanced', workspaceRoot: project });

    const second = await session(t, env, project);
    const [seen, own] = [await second.call('app_get_snapshot'), await first.call('app_get_snapshot')];
    for (const key of ['state', 'tasks', 'workers', 'pendingQuestions', 'profiles']) assert.deepEqual(seen[key], own[key], key);
    assert.equal(seen.state.orchestratorConversationId, 'first', 'Looking does not take the project over');
    await second.call('create_task', { title: 'From the second' });
    assert.deepEqual((await first.titles()).sort(), ['From the second', 'Shared']);
  });

  it('shows the project that the session opened, when its own folder is gone', async (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    activate(project, dataDir);
    const { call, titles } = await session(t, env, path.join(tmp, 'gone'));
    const shown = async () => (await call('app_get_snapshot')).state.workspaceRoot;
    assert.equal(await shown(), '');
    assert.equal((await call('open_workstream', { workspaceRoot: project })).state.workspaceRoot, project);
    assert.equal(await shown(), project, 'The open sidebar follows');
    await call('create_task', { title: 'From here' });
    assert.ok((await titles()).includes('From here'));
  });

  it('takes the project from its process, not from the spare session that Claude prepared', async (t) => {
    const { tmp, project, env } = setup(t);
    const { command, args, env: launched } = launch(env);
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command, args, cwd: env.HOME, env: { ...launched, WORKSTREAM_PROJECT_DIR: path.join(tmp, 'spare') },
    }));
    t.after(() => client.close());
    const { structuredContent } = await client.callTool({ name: 'app_get_snapshot', arguments: {} }) as any;
    assert.equal(structuredContent.state.workspaceRoot, project);
  });

  it('uses the main checkout from a session worktree, whatever root it is given', async (t) => {
    const { tmp, project, env } = setup(t);
    const worktree = addWorktree(tmp, project);
    const { call } = await session(t, env, worktree);
    const opened = await call('open_workstream', { workspaceRoot: worktree, orchestratorConversationId: SESSION });
    assert.equal(opened.state.workspaceRoot, project);
    await call('create_task', { title: 'One', workspaceRoot: worktree });
    await call('create_task', { title: 'Two' });
    await call('app_update_worker_profile', { delegationMode: 'balanced', workspaceRoot: worktree });
    assert.equal((await call('app_init_workstream', { workspaceRoot: worktree })).tasks.length, 2);
    assert.ok(fs.existsSync(path.join(project, '.workstream/profiles.claude-code.json')));
    assert.equal(fs.existsSync(path.join(worktree, '.workstream')), false);
  });

  it('shows no project rather than that of another session', async (t) => {
    const { tmp, project, dataDir, env } = setup(t);
    activate(project, dataDir);
    const gone = path.join(tmp, 'gone');
    for (const capabilities of [{}, { roots: {} }]) {
      const { call } = await session(t, env, gone, capabilities);
      await (await session(t, env, project)).call('open_workstream', { workspaceRoot: project });
      for (const tool of ['app_get_snapshot', 'open_workstream']) assert.equal((await call(tool)).state.workspaceRoot, '');
      assert.equal((await call('app_get_snapshot', { acceptActiveContextAfter: '2000-01-01T00:00:00Z' })).state.workspaceRoot, '');
      await assert.rejects(call('create_task', { title: 'Lost' }), /No workstream project resolved/);
    }
  });

  it('shares the project with Antigravity, but not the settings, and hands it over', async (t) => {
    const { project, home, env } = setup(t);
    const global = path.join(home, '.gemini/config/plugin-data/harness-workstream');
    fs.mkdirSync(global, { recursive: true });
    fs.writeFileSync(path.join(global, 'profiles.json'), JSON.stringify({ delegationMode: 'balanced', uiLanguage: 'zh-CN' }));
    const antigravity = new Client({ name: 'antigravity', version: '0.0.0' }, { capabilities: {} });
    await antigravity.connect(new StdioClientTransport({ command: 'node', args: [path.join(repoRoot, '../core/dist/index.js')], env, cwd: project }));
    t.after(() => antigravity.close());
    const agy = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await antigravity.callTool({ name, arguments: { workspaceRoot: project, ...args } });
      assert.notEqual(res.isError, true, JSON.stringify(res.content));
      return res.structuredContent as any;
    };
    const claude = await session(t, env, project);
    await agy('open_workstream', { orchestratorConversationId: 'agy' });
    await agy('create_task', { title: 'From Antigravity' });
    const text = async (name: string, args = {}) => {
      const res = await claude.client.callTool({ name, arguments: { workspaceRoot: project, ...args } });
      return `${res.isError ? 'ERROR ' : ''}${(res.content as { text: string }[])[0]!.text}`;
    };
    const question = { questions: [{ header: 'Pick', context: 'The task needs a choice.', question: 'Which?', options: ['A', 'B'] }] };
    await agy('queue_ask_user', question);
    await agy('update_task', { taskId: 'TASK-1', status: 'in_progress' });

    // Looking is free. Planning is not, until this side takes over.
    assert.match(await text('open_workstream', { orchestratorConversationId: SESSION }), /Antigravity orchestrates it now/);
    assert.equal((await agy('app_get_snapshot')).state.orchestratorConversationId, 'agy');
    assert.match(await text('create_task', { title: 'Too early' }), /^ERROR Antigravity orchestrates this project/);
    const handover = await text('take_over_workstream', { orchestratorConversationId: SESSION });
    assert.match(handover, /Took over from Antigravity/);
    assert.match(handover, /- TASK-1 \[in_progress\] From Antigravity/);
    assert.match(handover, /Which\?/);

    await claude.call('create_task', { title: 'From Claude' });
    await claude.call('app_update_worker_profile', { delegationMode: 'extreme', workspaceRoot: project });
    const [a, c] = [await agy('app_get_snapshot'), await claude.call('app_get_snapshot')];
    const shared = (snap: any) => [
      snap.tasks.map((task: { title: string }) => task.title), snap.pendingQuestions.length, snap.state.orchestratorHost, snap.state.orchestratorConversationId,
    ];
    for (const snap of [a, c]) assert.deepEqual(shared(snap), [['From Antigravity', 'From Claude'], 1, 'claude-code', SESSION]);
    assert.deepEqual([a.profiles.delegationMode, c.profiles.delegationMode], ['balanced', 'extreme']);
    assert.notEqual(c.profiles.uiLanguage, 'zh-CN');
    const kinds = (snap: any) => Object.fromEntries(snap.detectedClis.map((cli: any) => [cli.provider, Boolean(cli.native)]));
    assert.deepEqual([kinds(a).antigravity, kinds(a).claude, kinds(c).antigravity, kinds(c).claude], [true, false, false, true]);
    const refused = await antigravity.callTool({ name: 'create_task', arguments: { title: 'Too late', workspaceRoot: project } });
    assert.equal(refused.isError, true);
  });

  async function deferredBoard(t: TestContext) {
    const { project, dataDir, env } = setup(t);
    const store = activate(project, dataDir);
    store.saveState({ githubProject: {
      ...store.getState().githubProject, enabled: true, owner: 'org', repo: 'r', autoSyncOnTaskUpdate: false,
      projectId: 'P', statusFieldId: 'F', statusColumns: [{ name: 'Staging', id: 'S' }, { name: 'Done', id: 'D' }],
    } });
    for (const [id, number] of [['TASK-1', 2], ['TASK-2', 9]] as const) {
      store.createTask({ id, title: id, importedIssue: { owner: 'org', repo: 'r', number, url: `https://github.com/org/r/issues/${number}` } });
    }
    const now = new Date().toISOString();
    store.saveWorkerMeta({
      workerId: 'wrk_a', taskId: 'TASK-1', taskSource: 'github_project', title: 'Research', role: 'research',
      provider: 'claude', native: true, model: 'inherit', reasoningEffort: 'low', status: 'running',
      orchestratorNotified: false, createdAt: now, updatedAt: now,
    });
    assert.equal(adoptIssueIds(store), 0);
    const ag = new Client({ name: 'antigravity', version: '0.0.0' }, { capabilities: {} });
    await ag.connect(new StdioClientTransport({ command: 'node', args: [path.join(repoRoot, '../core/dist/index.js')], env, cwd: project }));
    t.after(() => ag.close());
    const call = async (name: string, args = {}) => {
      const result = await ag.callTool({ name, arguments: { workspaceRoot: project, ...args } });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      return result;
    };
    return { store, ag, project, env, call };
  }

  it('round-trips structured list_tasks IDs through public tools while snapshots keep internal IDs', async (t) => {
    const { store, call } = await deferredBoard(t);
    store.updateTask('TASK-2', { parentTaskId: 'TASK-1' });
    const listed = await call('list_tasks');
    const { tasks } = listed.structuredContent as { tasks: TaskBrief[] };
    const taskId = tasks.find(t => t.parentTaskId)!.id;
    const read = (await call('read_task', { taskId })).structuredContent as { task: TaskRecord; planPath: string };
    assert.equal(read.task.githubIssue?.number, 9);
    assert.deepEqual(tasks.map(t => [t.id, t.parentTaskId]).sort(), [['TASK-2', null], ['TASK-9', 'TASK-2']]);
    assert.ok(tasks.every(t => !('githubIssue' in t) && !('notes' in t)));
    assert.equal(read.planPath, store.taskPlanPath('TASK-2'));
    const updated = (await call('update_task', { taskId, notes: 'Issue 9', status: 'staging' })).structuredContent as { task: TaskRecord };
    assert.deepEqual([updated.task.id, updated.task.parentTaskId, updated.task.githubIssue?.number], ['TASK-9', 'TASK-2', 9]);
    assert.equal(store.readTask('TASK-2')?.notes, 'Issue 9');
    assert.equal(store.readTask('TASK-1')?.notes, '');

    const brief = (await call('open_workstream')).structuredContent as { activeTasks: TaskBrief[] };
    assert.deepEqual(brief.activeTasks.map(t => [t.id, t.parentTaskId]), [['TASK-9', 'TASK-2'], ['TASK-2', null]]);
    const snap = (await call('app_get_snapshot')).structuredContent as { tasks: TaskRecord[] };
    assert.deepEqual(snap.tasks.map(t => [t.id, t.parentTaskId]), [['TASK-1', null], ['TASK-2', 'TASK-1']]);
    assert.equal(store.readTask('TASK-2')?.status, 'staging');
    const filtered = (await call('list_tasks', { statuses: ['staging'] })).structuredContent as { tasks: TaskBrief[] };
    assert.deepEqual(filtered.tasks.map(t => [t.id, t.parentTaskId]), [['TASK-9', 'TASK-2']]);

    const created = (await call('create_task', { title: 'Draft', parentTaskId: tasks.find(t => !t.parentTaskId)!.id })).structuredContent as { task: TaskRecord };
    assert.equal(created.task.parentTaskId, 'TASK-2');
    assert.equal(store.readTask(created.task.id)?.parentTaskId, 'TASK-1');
    const finalized = (await call('finalize_task_review', {
      taskId, summary: 'Reviewed', question: { header: 'Next', question: 'Accept?', context: 'Review', options: ['Yes', 'No'] },
    })).structuredContent as { task: TaskRecord; questionSet: { taskId: string } };
    assert.deepEqual([finalized.task.id, finalized.task.parentTaskId, finalized.questionSet.taskId], ['TASK-9', 'TASK-2', 'TASK-9']);
    assert.equal(store.listQuestionSets()[0].taskId, 'TASK-2');

    const deleted = await call('delete_task', { taskId });
    assert.match((deleted.content as { text: string }[])[0].text, /^Deleted TASK-9 /);
    assert.equal((deleted.structuredContent as { id: string }).id, taskId);
    assert.equal(store.readTask('TASK-2'), null);
    assert.equal(store.readTask('TASK-1')?.githubIssue?.number, 2);
  });

  it('round-trips the public label through orchestrator tools and the internal ID through the sidebar', async (t) => {
    const { store, call } = await deferredBoard(t);
    const listed = (await call('list_tasks')).content as { text: string }[];
    const taskId = /^- `([^`]+)` \[todo\] TASK-1$/m.exec(listed[0].text)?.[1];
    assert.equal(taskId, 'TASK-2');
    const read = (await call('read_task', { taskId })).structuredContent as { task: TaskRecord };
    assert.deepEqual([read.task.id, read.task.githubIssue?.number], ['TASK-2', 2]);
    await call('update_task', { taskId, notes: 'Issue 2' });
    assert.equal(store.readTask('TASK-1')?.notes, 'Issue 2');
    assert.equal(store.readTask('TASK-2')?.notes, '');
    const spawned = (await call('spawn_worker', {
      taskId, provider: 'antigravity', role: 'review', title: 'Review', prompt: 'Review this task.',
    })).structuredContent as { worker: WorkerRunMeta };
    assert.equal(spawned.worker.taskId, 'TASK-1');
    assert.equal(store.readWorkerMeta(spawned.worker.workerId)?.taskId, 'TASK-1');
    const { tasks } = (await call('app_get_snapshot')).structuredContent as { tasks: TaskRecord[] };
    assert.equal(tasks.find(task => task.id === taskId)?.githubIssue?.number, 9);
    assert.equal(store.readTask('TASK-1')?.status, 'in_progress');
    assert.equal(store.readTask('TASK-2')?.status, 'todo');
    const accepted = await call('app_merge_and_verify', { taskId, action: 'accept' });
    assert.equal((accepted.structuredContent as { ok: boolean }).ok, true, JSON.stringify(accepted.content));
    assert.equal(store.readTask('TASK-2')?.status, 'done');
    assert.equal(store.readTask('TASK-1')?.status, 'in_progress');
  });

  it('targets the exact task ID from both sidebars while Issue renumbering waits', async (t) => {
    const { store, ag, project, env } = await deferredBoard(t);
    const claude = await session(t, env, project);
    for (const client of [ag, claude.client]) {
      store.updateTask('TASK-2', { status: 'staging' });
      const result = await client.callTool({ name: 'app_merge_and_verify', arguments: { workspaceRoot: project, taskId: 'TASK-2', action: 'accept' } });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      assert.equal((result.structuredContent as { ok: boolean }).ok, true, JSON.stringify(result.content));
      assert.equal(store.readTask('TASK-2')?.status, 'done');
      assert.equal(store.readTask('TASK-1')?.status, 'todo');
    }
    assert.equal(store.resolveTaskId('#2'), 'TASK-1');
    assert.equal(store.resolveTaskId('org/r#9'), 'TASK-2');
    assert.equal(store.resolveTaskId('TASK-1'), 'TASK-1');
    assert.equal(store.resolveTaskId('TASK-9', { preferInternalId: true }), 'TASK-2');
    assert.equal(store.resolveTaskId('TASK-9'), 'TASK-2');
  });

  it('serializes first claims across hosts even when the first reader pauses', async (t) => {
    const { project, dataDir, env, stops } = setup(t);
    const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
    store.initializeProject();
    // Pause Antigravity after reading unclaimed state. Claude Code tries to claim in that gap.
    const ag = spawn(process.execPath, ['--input-type=module', '-e', `
      import { WorkstreamStore } from '../core/dist/storage.js';
      import { requireOrchestrator } from '../core/dist/orchestrator.js';
      const store = new WorkstreamStore({ workspaceRoot: process.env.CLAUDE_PROJECT_DIR });
      const read = store.getState.bind(store);
      store.getState = () => {
        const state = read();
        store.getState = read;
        console.log('read');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        return state;
      };
      requireOrchestrator(store);
    `], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = once(ag, 'close');
    stops.push(() => closed);
    await Promise.race([once(ag.stdout, 'data'), closed]);
    assert.throws(() => requireOrchestrator(store), /Antigravity orchestrates this project/);
    assert.equal((await closed)[0], 0);
    assert.equal(store.getState().orchestratorHost, 'antigravity');
    assert.equal(fs.existsSync(`${store.statePath}.lock`), false, 'A refused claim releases the lock');
  });

  it('recovers a crashed opener and keeps the host and conversation together through takeover', (t) => {
    const { project, dataDir, env } = setup(t);
    const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
    store.initializeProject();
    store.saveState({ orchestratorHost: 'antigravity', orchestratorConversationId: 'first' });
    const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { WorkstreamStore } from '../core/dist/storage.js';
      import { claimOnOpen } from '../core/dist/orchestrator.js';
      const store = new WorkstreamStore({ workspaceRoot: process.env.CLAUDE_PROJECT_DIR });
      store.getState = () => process.exit(42);
      claimOnOpen(store, 'interrupted');
    `], { cwd: repoRoot, env, encoding: 'utf8' });
    assert.equal(crashed.status, 42, crashed.stderr);
    assert.ok(fs.existsSync(`${store.statePath}.lock`));
    const owner = () => {
      const state = store.getState();
      return [state.orchestratorHost, state.orchestratorConversationId];
    };
    claimOnOpen(store, SESSION);
    assert.deepEqual(owner(), ['antigravity', 'first']);
    assert.match(takeOver(store).summary, /Took over from Antigravity/);
    assert.deepEqual(owner(), ['claude-code', null]);
    claimOnOpen(store, SESSION);
    assert.deepEqual(owner(), ['claude-code', SESSION]);
    assert.equal(fs.existsSync(`${store.statePath}.lock`), false);
  });

  it('takes and names a task on a board by its Issue', async (t) => {
    const { project, dataDir, env } = setup(t);
    const store = activate(project, dataDir);
    store.saveState({
      taskSource: 'github_project',
      githubProject: { ...store.getState().githubProject, enabled: true, owner: 'org', repo: 'r', autoSyncOnTaskUpdate: false },
    });
    const { id } = store.createTask({ title: 'One', importedIssue: { owner: 'org', repo: 'r', number: 188, url: 'https://github.com/org/r/issues/188' } });
    const { client, call } = await session(t, env, project);
    const text = async (name: string, args = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text;
    assert.match(await text('list_tasks'), /^- `TASK-188` \[todo\] One$/);
    assert.match(await text('update_task', { taskId: '#188', notes: 'n' }), /^Updated TASK-188:/);
    assert.equal((await call('read_task', { taskId: '#188' })).planPath, store.taskPlanPath(id));
    const { item } = await call('request_attention', { taskId: '#188', note: 'Look', target: store.taskPlanPath(id) });
    assert.equal(item.taskId, id, 'Records keep the local ID');
    assert.match(await text('read_task', { taskId: '#7' }), /No task for Issue #7/);
  });

  it('binds the session project, and runs a CLI worker outside the session', async (t) => {
    const { tmp, project, home, env } = setup(t);
    const worktree = path.join(tmp, 'session-worktree');
    fs.mkdirSync(worktree);
    const bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    // Stands in for the Antigravity CLI: records its environment and exits without a handoff.
    fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\n[ "$1" = "--output-format" ] && env > "$HOME/worker-env"\nexit 0\n', { mode: 0o755 });
    const spec = launch({
      ...env,
      CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_USE_BEDROCK: '0',
    });
    const client = new Client({ name: 'claude-code', version: '0.0.0' }, { capabilities: { roots: {} } });
    client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [{ uri: pathToFileURL(worktree).href }] }));
    await client.connect(new StdioClientTransport({ ...spec, cwd: worktree }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      assert.notEqual(res.isError, true, JSON.stringify(res.content));
      return res.structuredContent;
    };

    try {
      await call('open_workstream', { workspaceRoot: project, orchestratorConversationId: SESSION });
      // Without a workspaceRoot, tools must not fall back to the session worktree.
      const { task } = await call('create_task', { title: 'Try a worker' }) as unknown as { task: { id: string } };
      assert.ok(fs.existsSync(path.join(project, '.workstream/tasks', task.id, 'task.json')));
      assert.equal(fs.existsSync(path.join(worktree, '.workstream')), false);

      const { worker } = await call('spawn_worker', {
        taskId: task.id, title: 'Try', prompt: 'Report the environment.', provider: 'antigravity', model: 'inherit', role: 'research',
      }) as unknown as { worker: WorkerRunMeta };
      const watch = spawnSync('node', [path.join(repoRoot, 'scripts/watch-worker.mjs'), worker.workerId,
        '--workspace', project, '--interval-ms', '50', '--timeout-sec', '20'], { encoding: 'utf8' });
      assert.equal(watch.status, 0, watch.stdout + watch.stderr);
      assert.match(watch.stdout, /STATUS=failed\nFAILURE_REASON=worker_exited_without_handoff/);

      const seen = Object.fromEntries(fs.readFileSync(path.join(home, 'worker-env'), 'utf8').split('\n').map((line) => line.split(/=(.*)/s)));
      assert.equal(seen.WORKSTREAM_WORKER_ID, worker.workerId);
      assert.equal(seen.CLAUDE_CODE_USE_BEDROCK, '0');
      for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PROJECT_DIR', 'WORKSTREAM_PROJECT_DIR']) {
        assert.equal(name in seen, false, name);
      }
    } finally {
      await client.close();
    }
  });

  describe('workers', () => {
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    /**
     * A project with a stand-in for the Antigravity CLI. It names its session and works until the test
     * writes `finish`. Then it leaves a handoff, or on `finish` = "empty" just ends, once.
     */
    function workerProject(t: TestContext) {
      const context = setup(t);
      const { project, dataDir, home, env } = context;
      const runs = path.join(home, 'runs.jsonl');
      const bin = path.join(home, '.local', 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'agy'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (!args.includes('-p')) process.exit(0);
const id = process.env.WORKSTREAM_WORKER_ID;
fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ pid: process.pid, resumed: args[args.indexOf('--conversation') + 1] === 'cli-1', message: args.at(-1) }) + '\\n');
console.log(JSON.stringify({ event: 'init', conversation_id: 'cli-1' }));
setInterval(() => {
  const finish = ${JSON.stringify(path.join(home, 'finish'))};
  if (!fs.existsSync(finish)) return;
  const how = fs.readFileSync(finish, 'utf8');
  if (how === 'empty') fs.writeFileSync(finish, 'done');
  else fs.writeFileSync(${JSON.stringify(path.join(project, '.workstream/handoffs'))} + '/' + id + '.json', JSON.stringify({
    workerId: id, taskId: 'TASK-1', successState: 'success', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Finished the whole job after the session that started it had been closed.', whatWasLeftUndone: '',
      verification: { commandsRun: [] }, discoveredIssues: [], salientSummary: 'The long job is done.',
    },
  }));
  process.exit(0);
}, 20);
`, { mode: 0o755 });
      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      const started = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
      const finish = (how = 'done') => fs.writeFileSync(path.join(home, 'finish'), how);
      t.after(() => {
        for (const { pid } of started()) if (alive(pid)) process.kill(pid, 'SIGKILL');
      });

      const spawn = async () => {
        const first = await session(t, env, project);
        await first.call('open_workstream', { workspaceRoot: project, orchestratorConversationId: SESSION });
        await first.call('create_task', { title: 'Long job' });
        const { worker } = await first.call('spawn_worker', { taskId: 'TASK-1', title: 'Work', prompt: 'Do the long job.', provider: 'antigravity', model: 'inherit', role: 'research' });
        const id: string = worker.workerId;
        const meta = () => store.readWorkerMeta(id)!;
        await until('the CLI names its session', () => meta().sessionId === 'cli-1');
        return { first, id, meta, hostFile: path.join(store.workerRunDir(id), 'host.pid') };
      };
      return { ...context, store, started, finish, spawn };
    }

    it('run on after their session has closed, and hand their work over', async (t) => {
      const { project, env, store, started, finish, spawn } = workerProject(t);
      const { first, id, meta, hostFile } = await spawn();
      await first.close();
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(alive(started()[0].pid), true);
      assert.equal(meta().status, 'running');

      finish();
      const watch = spawnSync('node', [path.join(repoRoot, 'scripts/watch-worker.mjs'), id,
        '--workspace', project, '--interval-ms', '50', '--timeout-sec', '20'], { encoding: 'utf8' });
      assert.match(watch.stdout, /STATUS=completed/, watch.stdout + watch.stderr);
      await until('the host ends', () => !fs.existsSync(hostFile));
      assert.equal(store.readTask('TASK-1')?.status, 'in_review');

      const { workers, handoffs } = await (await session(t, env, project)).call('list_workers', { workerId: id });
      assert.equal(workers[0].latestActivity, 'The long job is done.');
      assert.match(handoffs[id].handoff.whatWasImplemented, /after the session/);
    });

    it('retry by themselves after their session has closed', async (t) => {
      const { store, started, finish, spawn } = workerProject(t);
      store.initializeProject();
      store.updateProfiles({ delegationMode: 'balanced' });
      const { first, meta } = await spawn();
      await first.close();
      finish('empty');
      await until('the second attempt succeeds', () => meta().status === 'completed');
      assert.deepEqual(started().map((run) => run.resumed), [false, true]);
      assert.equal(meta().autoRetryCount, 1);
    });

    it('take a new direction, a stop and a restart from a later session', async (t) => {
      const { project, env, started, spawn } = workerProject(t);
      const { first, id, meta, hostFile } = await spawn();
      await first.close();
      const later = await session(t, env, project);

      const { worker } = await later.call('send_worker_message', { workerId: id, message: 'Use tabs' });
      await until('the CLI resumes', () => started().length === 2);
      assert.deepEqual(started().map((run) => alive(run.pid)), [false, true], 'Never two at a time');
      assert.deepEqual([started()[1].resumed, started()[1].message, worker.status], [true, 'Use tabs', 'running']);

      await later.call('interrupt_worker', { workerId: id });
      await until('the CLI stops', () => !alive(started()[1].pid));
      await until('the host ends', () => !fs.existsSync(hostFile));
      assert.equal(meta().status, 'interrupted');

      // A crash leaves the file behind, and its PID may belong to another program by now.
      fs.writeFileSync(hostFile, String(process.pid));
      await later.call('send_worker_message', { workerId: id, message: 'Go on' });
      await until('the CLI restarts', () => started().length === 3);
      assert.equal(meta().status, 'running');
      await later.call('interrupt_worker', { workerId: id });
      await until('the CLI stops again', () => !alive(started()[2].pid));
    });

    it('report why they could not start', async (t) => {
      const { project, env } = workerProject(t);
      const { call } = await session(t, env, project);
      await call('open_workstream', { workspaceRoot: project });
      await assert.rejects(call('spawn_worker', { taskId: 'TASK-9', title: 'x', prompt: 'Do the job.' }), /Task TASK-9 not found/);
      await assert.rejects(call('send_worker_message', { workerId: 'wrk_none', message: 'x' }), /not found/);
    });
  });

  it('offers no orchestration tools inside a claude worker', (t) => {
    const { env } = setup(t);
    const { command, args, env: serverEnv } = launch(env);
    const result = spawnSync(command, args, { env: { ...serverEnv, WORKSTREAM_WORKER_ID: 'wrk_a' }, encoding: 'utf8', timeout: 20_000 });
    assert.deepEqual([result.status, result.stdout], [0, '']);
  });
});
