import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createProjectTools } from '../../core/server/app-tools.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { WorkstreamSnapshot, WorkerRunMeta } from '../../core/server/types.js';
import { session } from './fixtures/mcp-session.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

const snapshotOf = (result: { structuredContent?: unknown }): WorkstreamSnapshot =>
  result.structuredContent as unknown as WorkstreamSnapshot;

function initRepo(dir: string, remote?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
  if (remote) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote], { stdio: 'ignore' });
}

describe('app workstream tools', () => {
  it('exposes the active workstream, all workstreams and workspace repos in snapshots', async (t) => {
    const base = makeDir('app-ws-snapshot-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initRepo(path.join(root, 'web'), 'https://github.com/acme/web.git');
    initRepo(path.join(root, 'api'), 'https://github.com/acme/api.git');

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const tools = createProjectTools(store);

    const initial = await tools.callTool('app_get_snapshot', {});
    const snap = snapshotOf(initial);
    assert.deepEqual(snap.workstream, { id: 'ws_default', name: 'Main' });
    assert.deepEqual(snap.workstreams?.map((stream) => [stream.name, stream.active]), [['Main', true]]);
    assert.deepEqual(snap.workspaceRepos?.map((repo) => repo.name), ['api', 'web']);
    assert.deepEqual(snap.workspaceRepos?.find((repo) => repo.name === 'web')?.github, {
      owner: 'acme', repo: 'web', remoteUrl: 'https://github.com/acme/web.git',
    });
  });

  it('creates, switches and refuses busy workstreams through app tools', async (t) => {
    const base = makeDir('app-ws-tools-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initRepo(root, 'https://github.com/acme/app.git');

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const tools = createProjectTools(store);

    const created = await tools.callTool('app_create_workstream', {
      name: 'Feature', description: 'Cross-repo work', activate: true,
    });
    const createdSnap = snapshotOf(created);
    const feature = createdSnap.workstream!;
    assert.equal(feature.name, 'Feature');
    assert.equal(feature.description, 'Cross-repo work');
    assert.deepEqual(
      createdSnap.workstreams?.map((stream) => [stream.name, stream.active]),
      [['Main', false], ['Feature', true]],
    );

    await assert.rejects(
      tools.callTool('app_create_workstream', { name: '  feature ' }),
      /already exists/i,
    );
    await assert.rejects(
      tools.callTool('app_create_workstream', { name: '   ' }),
      /must not be empty/i,
    );

    const now = new Date().toISOString();
    const busy: WorkerRunMeta = {
      workerId: 'wrk_busy', taskId: 'TASK-1', taskSource: 'native', title: 'Busy', role: 'implementation',
      provider: 'antigravity', model: 'inherit', reasoningEffort: 'high', status: 'running',
      orchestratorNotified: false, createdAt: now, updatedAt: now,
    };
    store.saveWorkerMeta(busy);
    await assert.rejects(
      tools.callTool('app_switch_workstream', { workstreamId: 'Main' }),
      /running or pending/i,
    );
    assert.equal(store.getWorkstreamMeta().name, 'Feature');
    store.saveWorkerMeta({ ...busy, status: 'completed', orchestratorNotified: true });

    const switched = await tools.callTool('app_switch_workstream', { workstreamId: 'Main' });
    const switchedSnap = snapshotOf(switched);
    assert.equal(switchedSnap.workstream?.name, 'Main');
    assert.deepEqual(
      switchedSnap.workstreams?.map((stream) => [stream.id, stream.active]).filter(([id]) => id === feature.id),
      [[feature.id, false]],
    );
  });

  it('switches and creates workstreams over MCP with fresh snapshots', async (t) => {
    const base = makeDir('app-ws-mcp-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    const home = path.join(base, 'home');
    fs.mkdirSync(root);
    fs.mkdirSync(home);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initRepo(root, 'https://github.com/acme/app.git');

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const { call, rpc } = await session(t, home, store, {
      WORKSTREAM_HOST: 'antigravity',
      WORKSTREAM_PROJECT_DIR: root,
      WORKSTREAM_EXPOSE_APP_TOOLS: '1',
    });

    const initial = snapshotOf(await call('app_get_snapshot'));
    assert.equal(initial.workstream?.name, 'Main');
    assert.equal(initial.workstreams?.length, 1);

    const created = snapshotOf(await call('app_create_workstream', {
      name: 'Release',
      description: 'Ship M6.2',
      activate: true,
    }));
    assert.equal(created.workstream?.name, 'Release');
    assert.equal(created.workstream?.description, 'Ship M6.2');
    assert.deepEqual(created.workstreams?.map((stream) => stream.name), ['Main', 'Release']);

    const duplicate = await rpc('tools/call', {
      name: 'app_create_workstream',
      arguments: { workspaceRoot: root, name: 'release' },
    }, 'app_create_workstream duplicate', undefined, true);
    assert.equal(duplicate.isError, true);
    assert.match(JSON.stringify(duplicate.content), /already exists/i);

    const switched = snapshotOf(await call('app_switch_workstream', { workstreamId: 'Main' }));
    assert.equal(switched.workstream?.name, 'Main');
    assert.equal(switched.workstreams?.find((stream) => stream.id === created.workstream?.id)?.active, false);

    const nextPoll = snapshotOf(await call('app_get_snapshot'));
    assert.equal(nextPoll.workstream?.name, 'Main');
    assert.equal(nextPoll.workstreams?.length, 2);
  });
});
