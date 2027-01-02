import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createProjectTools } from '../../core/server/app-tools.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { hasWorkspaceManifest } from '../../core/server/workstreams.js';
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

async function waitForFile(file: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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

  it('follows a caller workstream switch on the next tool call', async (t) => {
    const base = makeDir('app-ws-caller-switch-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    fs.mkdirSync(root);

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Main');
    const feature = store.createWorkstream({ name: 'Feature' }).stream;
    store.createTask({ title: 'Main task', status: 'in_review' });
    const featureStore = new WorkstreamStore({
      workspaceRoot: root, pluginDataDir: data, workstreamId: feature.id,
    });
    featureStore.createTask({ title: 'Feature task', status: 'in_review' });

    const tools = createProjectTools(store);
    store.switchWorkstream(feature.id);

    const snap = snapshotOf(await tools.callTool('app_get_snapshot', {}));
    assert.equal(snap.workstream?.id, feature.id);
    assert.equal(snap.tasks.find((task) => task.id === 'TASK-1')?.title, 'Feature task');

    const delivered = await tools.callTool('app_merge_and_verify', {
      taskId: 'TASK-1', action: 'accept',
    });
    assert.equal(
      (delivered.structuredContent as { ok?: boolean }).ok,
      true,
      JSON.stringify(delivered.content)
    );
    assert.equal(featureStore.readTask('TASK-1')?.status, 'done');
    const mainStore = new WorkstreamStore({
      workspaceRoot: root, pluginDataDir: data, workstreamId: 'ws_default',
    });
    assert.equal(mainStore.readTask('TASK-1')?.title, 'Main task');
    assert.equal(mainStore.readTask('TASK-1')?.status, 'in_review');
  });

  it('refuses to migrate a legacy layout while a merge is in flight', async (t) => {
    for (const activate of [false, true]) {
      const base = makeDir(`app-ws-legacy-migration-${activate ? 'activate' : 'inactive'}-`);
      const root = path.join(base, 'workspace');
      const data = path.join(base, 'plugin-data');
      t.after(() => fs.rmSync(base, { recursive: true, force: true }));
      initRepo(root);
      fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
      execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'add', 'base.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'init'], { stdio: 'ignore' });
      const baseCommit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

      const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
      store.initializeProject('Main');
      store.createTask({ title: 'Main task', status: 'in_review' });

      execFileSync('git', ['-C', root, 'checkout', '-q', '-b', 'ws/wrk_merge'], { stdio: 'ignore' });
      fs.writeFileSync(path.join(root, 'main-change.txt'), 'main\n');
      execFileSync('git', ['-C', root, 'add', 'main-change.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'work'], { stdio: 'ignore' });
      execFileSync('git', ['-C', root, 'checkout', '-q', 'main'], { stdio: 'ignore' });
      const now = new Date().toISOString();
      store.saveWorkerMeta({
        workerId: 'wrk_merge', taskId: 'TASK-1', taskSource: 'native', title: 'Main task', role: 'implementation',
        provider: 'codex', model: 'm1', reasoningEffort: 'high', status: 'completed',
        branchName: 'ws/wrk_merge', baseCommit, orchestratorNotified: true, createdAt: now, updatedAt: now,
      });

      const marker = path.join(base, 'merge-started');
      const release = path.join(base, 'merge-release');
      const hook = path.join(root, '.git', 'hooks', 'pre-commit');
      fs.writeFileSync(hook, `#!/bin/sh\n: > "${marker}"\nwhile [ ! -f "${release}" ]; do sleep 0.05; done\n`);
      fs.chmodSync(hook, 0o755);

      const tools = createProjectTools(store);
      const merging = tools.callTool('app_merge_and_verify', {
        taskId: 'TASK-1', action: 'local_merge', verify: false,
      });
      await waitForFile(marker);
      await assert.rejects(
        tools.callTool('app_create_workstream', { name: 'Feature', activate }),
        /merge or acceptance is still in progress/i
      );
      assert.equal(hasWorkspaceManifest(root), false);
      fs.writeFileSync(release, 'go');
      const result = await merging;
      assert.equal(
        (result.structuredContent as { ok?: boolean }).ok,
        true,
        JSON.stringify(result.content)
      );
      assert.equal(store.readTask('TASK-1')?.status, 'done');

      const created = snapshotOf(await tools.callTool('app_create_workstream', {
        name: 'Feature', activate,
      }));
      assert.equal(hasWorkspaceManifest(root), true);
      assert.deepEqual(created.workstreams?.map((stream) => stream.name), ['Main', 'Feature']);
      assert.equal(created.workstream?.name, activate ? 'Feature' : 'Main');
      const mainStore = new WorkstreamStore({
        workspaceRoot: root, pluginDataDir: data, workstreamId: 'ws_default',
      });
      assert.equal(mainStore.readTask('TASK-1')?.status, 'done');
    }
  });

  it('keeps an in-flight merge bound to its starting workstream after switching', async (t) => {
    const base = makeDir('app-ws-merge-switch-');
    const root = path.join(base, 'workspace');
    const data = path.join(base, 'plugin-data');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initRepo(root);
    fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
    execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'add', 'base.txt'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'init'], { stdio: 'ignore' });
    const baseCommit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    const setup = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    setup.initializeProject('Main');
    const feature = setup.createWorkstream({ name: 'Feature' }).stream;
    const main = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data, workstreamId: 'ws_default' });
    const featureStore = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data, workstreamId: feature.id });
    main.createTask({ title: 'Main task', status: 'in_review' });
    featureStore.createTask({ title: 'Feature task', status: 'in_review' });

    execFileSync('git', ['-C', root, 'checkout', '-q', '-b', 'ws/wrk_merge'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(root, 'main-change.txt'), 'main\n');
    execFileSync('git', ['-C', root, 'add', 'main-change.txt'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'work'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'checkout', '-q', 'main'], { stdio: 'ignore' });
    const now = new Date().toISOString();
    main.saveWorkerMeta({
      workerId: 'wrk_merge', taskId: 'TASK-1', taskSource: 'native', title: 'Main task', role: 'implementation',
      provider: 'codex', model: 'm1', reasoningEffort: 'high', status: 'completed',
      branchName: 'ws/wrk_merge', baseCommit, orchestratorNotified: true, createdAt: now, updatedAt: now,
    });

    const marker = path.join(base, 'merge-started');
    const release = path.join(base, 'merge-release');
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, `#!/bin/sh\n: > "${marker}"\nwhile [ ! -f "${release}" ]; do sleep 0.05; done\n`);
    fs.chmodSync(hook, 0o755);

    const active = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    const tools = createProjectTools(active);
    const merging = tools.callTool('app_merge_and_verify', { taskId: 'TASK-1', action: 'local_merge', verify: false });
    await waitForFile(marker);
    const switched = snapshotOf(await tools.callTool('app_switch_workstream', { workstreamId: 'Feature' }));
    assert.equal(switched.workstream?.name, 'Feature');
    fs.writeFileSync(release, 'go');
    const result = await merging;
    assert.equal((result.structuredContent as { ok?: boolean }).ok, true, JSON.stringify(result.content));

    assert.equal(new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data, workstreamId: 'ws_default' })
      .readTask('TASK-1')?.status, 'done');
    const untouched = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data, workstreamId: feature.id })
      .readTask('TASK-1');
    assert.equal(untouched?.title, 'Feature task');
    assert.equal(untouched?.status, 'in_review');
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
