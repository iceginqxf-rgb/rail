import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  WorkstreamStore,
} from '../../core/server/storage.js';
import {
  DEFAULT_STREAM_ID,
  detectWorkspaceRepos,
  readWorkspaceManifest,
} from '../../core/server/workstreams.js';
import type { WorkerRunMeta } from '../../core/server/types.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

function initRepo(dir: string, remote?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
}

describe('workspace repos and multi-workstream storage', () => {
  it('detects zero, single-root and multi-child repositories with GitHub remotes', (t) => {
    const base = makeDir('ws-repos-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const empty = path.join(base, 'empty');
    fs.mkdirSync(empty);
    assert.deepEqual(detectWorkspaceRepos(empty), []);

    const single = path.join(base, 'single-app');
    initRepo(single, 'https://github.com/acme/single-app.git');
    assert.deepEqual(detectWorkspaceRepos(single), [{
      id: 'single-app',
      name: 'single-app',
      path: '.',
      github: {
        owner: 'acme',
        repo: 'single-app',
        remoteUrl: 'https://github.com/acme/single-app.git',
      },
    }]);

    const parent = path.join(base, 'parent');
    fs.mkdirSync(parent);
    initRepo(path.join(parent, 'web'), 'git@github.com:acme/web.git');
    initRepo(path.join(parent, 'api'));
    fs.mkdirSync(path.join(parent, '.hidden-repo'));
    fs.mkdirSync(path.join(parent, 'node_modules'));
    fs.symlinkSync(path.join(parent, 'web'), path.join(parent, 'linked-web'), 'dir');
    const repos = detectWorkspaceRepos(parent);
    assert.deepEqual(repos.map(repo => repo.id), ['api', 'web']);
    assert.deepEqual(repos.find(repo => repo.id === 'web'), {
      id: 'web',
      name: 'web',
      path: 'web',
      github: { owner: 'acme', repo: 'web', remoteUrl: 'git@github.com:acme/web.git' },
    });
  });

  it('upgrades a flat project on create, isolates streams and enforces stream names', (t) => {
    const base = makeDir('ws-streams-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    fs.mkdirSync(root);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const legacy = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    legacy.initializeProject('Legacy');
    legacy.createTask({ title: 'Legacy task' });
    legacy.updateProfiles({ delegationMode: 'balanced' });

    const created = legacy.createWorkstream({ name: 'Feature', description: 'Feature stream' });
    assert.equal(created.created, true);
    assert.notEqual(created.stream.id, DEFAULT_STREAM_ID);
    const manifest = readWorkspaceManifest(root);
    assert.ok(manifest);
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.activeWorkstreamId, DEFAULT_STREAM_ID);
    assert.deepEqual(manifest.streams.map(stream => stream.name), ['Legacy', 'Feature']);
    assert.equal(fs.existsSync(path.join(root, '.workstream', 'streams', DEFAULT_STREAM_ID, 'state.json')), true);
    assert.equal(fs.existsSync(path.join(root, '.workstream', 'streams', created.stream.id, 'state.json')), true);
    assert.equal(fs.existsSync(path.join(root, '.workstream', 'state.json')), false);

    const legacyStore = new WorkstreamStore({
      workspaceRoot: root, pluginDataDir: data, workstreamId: DEFAULT_STREAM_ID,
    });
    const featureStore = new WorkstreamStore({
      workspaceRoot: root, pluginDataDir: data, workstreamId: created.stream.id,
    });
    assert.deepEqual(legacyStore.listTasks().tasks.map(task => [task.id, task.title]), [['TASK-1', 'Legacy task']]);
    assert.deepEqual(featureStore.listTasks().tasks, []);
    featureStore.createTask({ title: 'Feature task one' });
    featureStore.createTask({ title: 'Feature task two' });
    assert.deepEqual(featureStore.listTasks().tasks.map(task => task.id), ['TASK-1', 'TASK-2']);
    assert.deepEqual(legacyStore.listTasks().tasks.map(task => task.id), ['TASK-1']);
    assert.equal(featureStore.getProfiles().delegationMode, 'balanced');
    assert.equal(featureStore.worktreesDir, legacyStore.worktreesDir);
    assert.equal(featureStore.worktreesDir, path.join(root, '.workstream', 'worktrees'));
    assert.equal(legacyStore.profilesPath, path.join(root, '.workstream', legacyStore.hostDescriptor.profilesFile));

    assert.throws(() => legacyStore.createWorkstream({ name: '  feature  ' }), /already exists/i);
    assert.throws(() => legacyStore.createWorkstream({ name: '   ' }), /must not be empty/i);

    const registry = legacyStore.listWorkstreams();
    assert.equal(registry.streams.length, 2);
    assert.equal(registry.streams.find(stream => stream.id === created.stream.id)?.totalTasks, 2);
    assert.equal(registry.activeWorkstreamId, DEFAULT_STREAM_ID);
  });

  it('switches active streams and refuses to switch away from busy workers', (t) => {
    const base = makeDir('ws-switch-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    fs.mkdirSync(root);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const second = store.createWorkstream({ name: 'Second' }).stream;
    const switched = store.switchWorkstream('Second');
    assert.equal(switched.switched, true);
    assert.equal(switched.activeWorkstreamId, second.id);
    assert.equal(store.workstreamId, second.id);
    assert.equal(readWorkspaceManifest(root)?.activeWorkstreamId, second.id);
    assert.equal(store.switchWorkstream(second.id).switched, false);

    const busyMeta: WorkerRunMeta = {
      workerId: 'wrk_busy', taskId: 'TASK-1', taskSource: 'native', title: 'busy', role: 'implementation',
      provider: 'antigravity', model: 'inherit', reasoningEffort: 'high', status: 'running', pid: 999999,
      orchestratorNotified: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.join(store.runsDir, busyMeta.workerId), { recursive: true });
    fs.writeFileSync(path.join(store.runsDir, busyMeta.workerId, 'meta.json'), JSON.stringify(busyMeta));
    assert.throws(() => store.switchWorkstream('Main'), /running or pending/i);
    const forced = store.switchWorkstream('Main', { force: true });
    assert.equal(forced.activeWorkstreamId, DEFAULT_STREAM_ID);
  });

  it('exposes stream tools and the brief over MCP', async (t) => {
    const base = makeDir('ws-mcp-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    const home = path.join(base, 'home');
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const feature = store.createWorkstream({ name: 'Feature' }).stream;
    const client = new Client({ name: 'stream-test', version: '1' }, { capabilities: {} });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
      cwd: root,
      env: {
        HOME: home,
        WORKSTREAM_HOST: 'antigravity',
        WORKSTREAM_DATA_DIR: data,
        WORKSTREAM_PROJECT_DIR: root,
        WORKSTREAM_EXPOSE_APP_TOOLS: '0',
      },
    });
    t.after(async () => {
      await client.close();
    });
    await client.connect(transport);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
      return result.structuredContent as Record<string, any>;
    };

    const opened = await call('open_workstream', { workspaceRoot: root });
    assert.equal(opened.workstream?.id, DEFAULT_STREAM_ID);
    assert.deepEqual(opened.otherWorkstreams?.map((stream: { id: string }) => stream.id), [feature.id]);

    const listed = await call('list_workstreams', { workspaceRoot: root });
    assert.equal(listed.activeWorkstreamId, DEFAULT_STREAM_ID);
    assert.equal(listed.streams.length, 2);
    assert.ok(Array.isArray(listed.repos));

    const created = await call('create_workstream', {
      workspaceRoot: root, name: 'Third', activate: true,
    });
    assert.equal(created.workstream.name, 'Third');
    assert.equal(created.activeWorkstreamId, created.workstream.id);

    const openedById = await call('open_workstream', { workspaceRoot: root, workstreamId: feature.id });
    assert.equal(openedById.workstream?.id, feature.id);
    assert.equal(openedById.workstream?.active, true);

    const switched = await call('switch_workstream', { workspaceRoot: root, workstreamId: 'Third' });
    assert.equal(switched.activeWorkstreamId, created.workstream.id);
  });
});
