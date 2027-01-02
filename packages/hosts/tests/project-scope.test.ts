import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  isActiveContextFresh,
  isDisallowedWorkspaceRoot,
  isPluginInstallDir,
  listKnownProjects,
  readActiveWorkspaceContext,
  readGlobalProfiles,
  resolveWorkspaceFromActiveContext,
  updateGlobalProfiles,
  WorkstreamStore,
  writeActiveWorkspaceContext,
} from '../../core/server/storage.js';
import { defaultWorkerProfiles } from '../../core/server/storage.js';

function makeTempDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function runHook(script: string, input: Record<string, unknown>, env?: Record<string, string>) {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const result = spawnSync('node', [path.join(repoRoot, script)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 10000,
  });
  return result;
}

describe('Project-scoped WorkstreamStore', () => {
  it('isolates tasks, workers, and state between two project roots sharing one pluginDataDir', () => {
    const tmp = makeTempDir('ws-scope-');
    const projectA = path.join(tmp, 'project-a');
    const projectB = path.join(tmp, 'project-b');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const storeA = new WorkstreamStore({ workspaceRoot: projectA, pluginDataDir: dataDir });
      const storeB = new WorkstreamStore({ workspaceRoot: projectB, pluginDataDir: dataDir });
      storeA.initializeProject('Project A');
      storeB.initializeProject('Project B');

      const taskA = storeA.createTask({ title: 'A-only task' });
      const taskB = storeB.createTask({ title: 'B-only task' });
      assert.equal(taskA.id, 'TASK-1');
      assert.equal(taskB.id, 'TASK-1'); // independent numbering per project

      // A worker meta record in A must not appear in B.
      storeA.saveWorkerMeta({
        workerId: 'wrk_a1',
        taskId: 'TASK-1',
        taskSource: 'native',
        title: 'Worker A1',
        role: 'implementation',
        provider: 'droid',
        model: 'test-model',
        reasoningEffort: 'high',
        status: 'running',
        failureReason: null,
        handoffPath: null,
        worktreePath: null,
        orchestratorNotified: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      assert.equal(storeA.listTasks().tasks.length, 1);
      assert.equal(storeB.listTasks().tasks.length, 1);
      assert.equal(storeB.readTask('TASK-1')?.title, 'B-only task');
      assert.equal(storeA.listWorkers().length, 1);
      assert.equal(storeB.listWorkers().length, 0);

      // State files live under each project's own .workstream dir.
      assert.equal(storeA.isInitialized(), true);
      assert.equal(storeB.isInitialized(), true);
      assert.ok(fs.existsSync(path.join(projectA, '.workstream', 'state.json')));
      assert.ok(fs.existsSync(path.join(projectB, '.workstream', 'state.json')));

      // projects.json registry lists both projects with counts.
      const known = listKnownProjects(dataDir);
      const roots = known.map((k) => k.workspaceRoot).sort();
      assert.deepEqual(roots, [projectA, projectB].sort());
      const entryA = known.find((k) => k.workspaceRoot === projectA)!;
      assert.equal(entryA.taskCount, 1);
      assert.equal(entryA.runningWorkerCount, 1);
      const entryB = known.find((k) => k.workspaceRoot === projectB)!;
      assert.equal(entryB.taskCount, 1);
      assert.equal(entryB.runningWorkerCount, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('createIfMissing=false does not create .workstream on disk; initializeProject registers and git-excludes', () => {
    const tmp = makeTempDir('ws-init-');
    const project = path.join(tmp, 'fresh-project');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      const store = new WorkstreamStore({
        workspaceRoot: project,
        pluginDataDir: dataDir,
        createIfMissing: false,
      });
      assert.equal(store.isInitialized(), false);
      assert.equal(fs.existsSync(path.join(project, '.workstream')), false);
      // Reading state must not create directories.
      const state = store.getState();
      assert.equal(state.workspaceRoot, project);
      assert.equal(fs.existsSync(path.join(project, '.workstream')), false);

      assert.equal(store.getProfiles().delegationMode, 'default');
      assert.throws(() => store.updateProfiles({ autoNotifyOrchestrator: false }), /Initialize/);
      assert.equal(fs.existsSync(path.join(project, '.workstream')), false);

      // initializeProject creates layout + state.json + registry entry.
      store.initializeProject('Fresh Project');
      assert.equal(store.isInitialized(), true);
      assert.ok(fs.existsSync(path.join(project, '.workstream', 'state.json')));
      const known = listKnownProjects(dataDir);
      assert.equal(known.length, 1);
      assert.equal(known[0].workspaceRoot, project);
      assert.equal(known[0].title, 'Fresh Project');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('appends .workstream/ to .git/info/exclude inside a git repo without touching .gitignore', () => {
    const tmp = makeTempDir('ws-git-');
    const project = path.join(tmp, 'git-project');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      execFileSync('git', ['init', '-q'], { cwd: project });
      const store = new WorkstreamStore({
        workspaceRoot: project,
        pluginDataDir: dataDir,
        createIfMissing: false,
      });
      store.initializeProject();
      const excludePath = path.join(project, '.git', 'info', 'exclude');
      const exclude = fs.readFileSync(excludePath, 'utf8');
      assert.match(exclude, /^\.workstream\/$/m);
      assert.equal(fs.existsSync(path.join(project, '.gitignore')), false);

      // Second init must not duplicate the entry.
      store.initializeProject();
      const exclude2 = fs.readFileSync(excludePath, 'utf8');
      assert.equal(exclude2.match(/^\.workstream\/$/gm)?.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('freezes all project fields on first save and never revives deleted template roles', () => {
    const tmp = makeTempDir('ws-profiles-');
    const projectA = path.join(tmp, 'pa');
    const projectB = path.join(tmp, 'pb');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const storeA = new WorkstreamStore({ workspaceRoot: projectA, pluginDataDir: dataDir });
      const storeB = new WorkstreamStore({ workspaceRoot: projectB, pluginDataDir: dataDir });
      storeA.initializeProject('A');
      storeB.initializeProject('B');

      const globalPath = path.join(dataDir, 'profiles.json');
      const review = { provider: 'codex', model: 'gpt-5', reasoningEffort: 'low' } as const;
      updateGlobalProfiles(dataDir, { roleOverrides: { review }, uiLanguage: 'en' });
      const original = fs.readFileSync(globalPath, 'utf8');
      storeA.updateProfiles({ autoNotifyOrchestrator: false });
      const frozen = JSON.parse(fs.readFileSync(storeA.profilesPath, 'utf8'));
      assert.deepEqual(frozen, {
        defaultProfile: defaultWorkerProfiles().defaultProfile,
        roleOverrides: { review }, autoNotifyOrchestrator: false,
        delegationMode: 'default', updatedAt: frozen.updatedAt,
      });
      assert.ok(Date.parse(frozen.updatedAt));
      storeA.updateProfiles({ roleOverrides: { review: null } });
      storeA.updateProfiles({ defaultProfile: review });
      assert.equal(fs.readFileSync(globalPath, 'utf8'), original);
      fs.writeFileSync(globalPath, JSON.stringify({ ...JSON.parse(original),
        updatedAt: '2099-01-01T00:00:00Z', delegationMode: 'balanced', uiLanguage: 'ja' }));
      assert.deepEqual(storeA.getProfiles().roleOverrides, {});
      assert.equal(storeA.getProfiles().uiLanguage, 'ja');
      assert.equal(storeA.getProfiles().autoNotifyOrchestrator, false);
      assert.equal(storeA.getProfiles().delegationMode, 'default');
      assert.deepEqual(storeB.resolveProfileForRole('review'), review);
      assert.equal(storeB.getProfiles().defaultProfile.provider, 'antigravity');
      assert.equal(storeB.getProfiles().autoNotifyOrchestrator, true);
      assert.equal(storeB.getProfiles().delegationMode, 'balanced');
      assert.equal(fs.existsSync(storeB.profilesPath), false);
      fs.rmSync(globalPath);
      assert.deepEqual(storeA.getProfiles().defaultProfile, review);
      assert.equal(fs.existsSync(globalPath), false);
      assert.deepEqual({ ...readGlobalProfiles(dataDir), updatedAt: '' }, { ...defaultWorkerProfiles(), updatedAt: '' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('propagates uiLanguage from a project-scoped update to stale project profiles', () => {
    const tmp = makeTempDir('ws-uilang-');
    const projectA = path.join(tmp, 'pa');
    const projectB = path.join(tmp, 'pb');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const storeA = new WorkstreamStore({ workspaceRoot: projectA, pluginDataDir: dataDir });
      const storeB = new WorkstreamStore({ workspaceRoot: projectB, pluginDataDir: dataDir });
      storeA.initializeProject('A');
      storeB.initializeProject('B');

      // Simulate an older project B with a stale worker-profiles.json that has
      // no uiLanguage (and an older updatedAt than the global file will get).
      const staleB = {
        ...defaultWorkerProfiles(),
        defaultProfile: { provider: 'pi', model: 'old-model', reasoningEffort: 'low' },
        updatedAt: '2020-01-01T00:00:00.000Z',
      };
      fs.writeFileSync(
        path.join(projectB, '.workstream', 'worker-profiles.json'),
        JSON.stringify(staleB, null, 2) + '\n',
        'utf8'
      );

      // Project A sets the UI language.
      storeA.updateProfiles({ uiLanguage: 'en' });

      // Project B immediately sees the language override even though its own
      // worker-profiles.json is stale.
      assert.equal(storeB.getProfiles().uiLanguage, 'en');

      // A later project-A update that does not touch uiLanguage must not lose it.
      storeA.updateProfiles({
        defaultProfile: { provider: 'codex', model: 'gpt-5', reasoningEffort: 'high' },
      });
      const profilesB2 = storeB.getProfiles();
      assert.equal(profilesB2.uiLanguage, 'en');
      assert.equal(profilesB2.defaultProfile.provider, 'antigravity');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('updateGlobalProfiles persists and reads uiLanguage without a bound project', () => {
    const tmp = makeTempDir('ws-uilang-global-');
    const dataDir = path.join(tmp, 'plugin-data');
    try {
      const updated = updateGlobalProfiles(dataDir, { uiLanguage: 'zh-CN' });
      assert.equal(updated.uiLanguage, 'zh-CN');
      const reread = readGlobalProfiles(dataDir);
      assert.equal(reread.uiLanguage, 'zh-CN');

      // Updating unrelated fields preserves uiLanguage.
      const updated2 = updateGlobalProfiles(dataDir, {
        autoNotifyOrchestrator: false,
      });
      assert.equal(updated2.uiLanguage, 'zh-CN');
      assert.equal(updated2.autoNotifyOrchestrator, false);

      // A store with only the global file picks it up too.
      const project = path.join(tmp, 'proj');
      fs.mkdirSync(project, { recursive: true });
      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      store.initializeProject('P');
      assert.equal(store.getProfiles().uiLanguage, 'zh-CN');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('saveState registers project and binds conversation workspaces', () => {
    const tmp = makeTempDir('ws-reg-');
    const project = path.join(tmp, 'proj');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(project, { recursive: true });
    try {
      const store = new WorkstreamStore({ workspaceRoot: project, pluginDataDir: dataDir });
      store.initializeProject('Reg Project');
      store.saveState({ active: true, orchestratorConversationId: 'conv-1' });

      const known = listKnownProjects(dataDir);
      assert.equal(known.length, 1);
      assert.equal(known[0].workspaceRoot, project);

      const convMap = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'conversation-workspaces.json'), 'utf8')
      ) as Record<string, string>;
      assert.equal(convMap['conv-1'], project);

      const orchReg = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'active-orchestrators.json'), 'utf8')
      ) as Record<string, string>;
      assert.equal(orchReg['conv-1'], path.join(project, '.workstream'));

      // readActiveWorkspaceContext returns null when file missing.
      fs.rmSync(path.join(dataDir, 'active-context.json'), { force: true });
      assert.equal(readActiveWorkspaceContext(dataDir), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Workspace Resolution Helpers', () => {
  it('isPluginInstallDir matches exact and symlinked plugin paths, rejects unrelated dirs', () => {
    const tmp = makeTempDir('ws-plugin-dir-');
    const pluginRoot = path.join(tmp, 'plugin-root');
    const nested = path.join(pluginRoot, 'dist', 'server');
    const unrelated = path.join(tmp, 'other-project');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(unrelated, { recursive: true });

    // Symlink to plugin root
    const linkPath = path.join(tmp, 'plugin-link');
    fs.symlinkSync(pluginRoot, linkPath, 'dir');

    assert.equal(isPluginInstallDir(pluginRoot, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(nested, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(linkPath, [pluginRoot]), true);
    assert.equal(isPluginInstallDir(unrelated, [pluginRoot]), false);
    assert.equal(isPluginInstallDir(tmp, [pluginRoot]), false);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('isDisallowedWorkspaceRoot rejects home, root, temp and system dirs but not projects below them', () => {
    for (const dir of [
      os.homedir(),
      `${os.homedir()}/`,
      path.parse(os.homedir()).root,
      os.tmpdir(),
      '/tmp',
      '/tmp/',
      '/private/tmp',
      '/var',
      '/private/var',
    ]) {
      assert.equal(isDisallowedWorkspaceRoot(dir), true, dir);
    }

    const tmp = makeTempDir('ws-disallowed-');
    try {
      const link = path.join(tmp, 'home-link');
      fs.symlinkSync(os.homedir(), link, 'dir');
      assert.equal(isDisallowedWorkspaceRoot(link), true);

      assert.equal(isDisallowedWorkspaceRoot(tmp), false);
      assert.equal(isDisallowedWorkspaceRoot('/tmp/some-project'), false);
      assert.equal(isDisallowedWorkspaceRoot(path.join(os.homedir(), 'some-project')), false);
      assert.equal(isDisallowedWorkspaceRoot(path.resolve(import.meta.dirname, '..')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('isActiveContextFresh returns true for recent, false for stale/invalid/null', () => {
    const now = Date.now();
    const recent5s = new Date(now - 5_000).toISOString();
    const recent4m = new Date(now - 4 * 60_000).toISOString();
    const stale6m = new Date(now - 6 * 60_000).toISOString();
    const invalid = 'not-a-date';

    // Default window is 5 minutes (300s).
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: recent5s }, now), true);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: recent4m }, now), true);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: stale6m }, now), false);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: invalid }, now), false);
    assert.equal(isActiveContextFresh(null, now), false);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp' }, now), false);

    // Custom maxAge
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: stale6m }, now, 420_000), true);
    assert.equal(isActiveContextFresh({ workspaceRoot: '/tmp', updatedAt: recent4m }, now, 60_000), false);
  });

  it('writeActiveWorkspaceContext writes a fresh active-context.json that passes isActiveContextFresh', () => {
    const tmp = makeTempDir('ws-active-ctx-');
    try {
      const dataDir = path.join(tmp, 'plugin-data');
      fs.mkdirSync(dataDir, { recursive: true });
      const workspaceRoot = path.join(tmp, 'project-a');
      fs.mkdirSync(workspaceRoot, { recursive: true });

      writeActiveWorkspaceContext(dataDir, {
        workspaceRoot,
        conversationId: 'conv-1',
      });

      const ctx = readActiveWorkspaceContext(dataDir);
      assert.ok(ctx);
      assert.equal(ctx.workspaceRoot, workspaceRoot);
      assert.equal(ctx.conversationId, 'conv-1');
      assert.ok(ctx.updatedAt);
      assert.equal(isActiveContextFresh(ctx), true);

      // The file on disk contains a parseable updatedAt within the 60s window.
      const raw = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8')
      ) as { updatedAt?: string };
      assert.ok(raw.updatedAt);
      assert.equal(Number.isNaN(Date.parse(raw.updatedAt)), false);
      assert.ok(Date.now() - Date.parse(raw.updatedAt) < 60_000);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolveWorkspaceFromActiveContext binds regardless of updatedAt age when dir exists', () => {
    const tmp = makeTempDir('ws-resolve-ctx-');
    try {
      const project = path.join(tmp, 'project-a');
      fs.mkdirSync(project, { recursive: true });
      const now = Date.now();

      // 2 hours ago — previously outside the 5-minute freshness window.
      const ctx2h = {
        workspaceRoot: project,
        conversationId: 'conv-old',
        updatedAt: new Date(now - 2 * 60 * 60_000).toISOString(),
      };
      const res2h = resolveWorkspaceFromActiveContext(ctx2h);
      assert.deepEqual(res2h, { kind: 'bound', workspaceRoot: project });

      // 7 days ago — still bound as long as the directory exists.
      const ctx7d = {
        workspaceRoot: project,
        conversationId: 'conv-ancient',
        updatedAt: new Date(now - 7 * 24 * 60 * 60_000).toISOString(),
      };
      const res7d = resolveWorkspaceFromActiveContext(ctx7d);
      assert.deepEqual(res7d, { kind: 'bound', workspaceRoot: project });

      // workspaceRoot: null is an explicit unbound signal — never falls back.
      const unboundFresh = {
        workspaceRoot: null,
        conversationId: 'conv-unbound',
        updatedAt: new Date(now).toISOString(),
      };
      assert.deepEqual(resolveWorkspaceFromActiveContext(unboundFresh), { kind: 'unbound' });
      const unboundStale = {
        workspaceRoot: null,
        conversationId: 'conv-unbound',
        updatedAt: new Date(now - 30 * 24 * 60 * 60_000).toISOString(),
      };
      assert.deepEqual(resolveWorkspaceFromActiveContext(unboundStale), { kind: 'unbound' });

      // Directory missing -> missing (allows cwd fallback downstream).
      const missingDir = path.join(tmp, 'does-not-exist');
      const ctxMissingDir = {
        workspaceRoot: missingDir,
        conversationId: 'conv-gone',
        updatedAt: new Date(now).toISOString(),
      };
      assert.deepEqual(resolveWorkspaceFromActiveContext(ctxMissingDir), { kind: 'missing' });

      // Empty / whitespace workspaceRoot -> missing.
      assert.deepEqual(
        resolveWorkspaceFromActiveContext({ workspaceRoot: '', updatedAt: new Date(now).toISOString() }),
        { kind: 'missing' }
      );
      assert.deepEqual(
        resolveWorkspaceFromActiveContext({ workspaceRoot: '   ', updatedAt: new Date(now).toISOString() }),
        { kind: 'missing' }
      );

      // null context -> missing.
      assert.deepEqual(resolveWorkspaceFromActiveContext(null), { kind: 'missing' });

      // Custom exists predicate is honored (e.g. test doubles).
      const ctxAny = {
        workspaceRoot: '/virtual/root',
        conversationId: 'conv-virtual',
        updatedAt: new Date(now).toISOString(),
      };
      assert.deepEqual(
        resolveWorkspaceFromActiveContext(ctxAny, { exists: () => true }),
        { kind: 'bound', workspaceRoot: '/virtual/root' }
      );
      assert.deepEqual(
        resolveWorkspaceFromActiveContext(ctxAny, { exists: () => false }),
        { kind: 'missing' }
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('track-workspace hook', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const hookPath = path.join(repoRoot, 'hooks', 'track-workspace.mjs');

  it('writes active-context.json for workspacePaths, switches projects, handles unbound and recorded conversations', () => {
    const tmp = makeTempDir('ws-hook-track-');
    const projectA = path.join(tmp, 'project-a');
    const projectB = path.join(tmp, 'project-b');
    const dataDir = path.join(tmp, 'plugin-data');
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    try {
      const env = { WORKSTREAM_DATA_DIR: '', PLUGIN_DATA: dataDir };
      const ctxPath = path.join(dataDir, 'active-context.json');
      const convMapPath = path.join(dataDir, 'conversation-workspaces.json');

      // 1. workspacePaths: [projectA] -> binds projectA
      const r1 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-a',
        workspacePaths: [projectA],
      }, env);
      assert.equal(r1.status, 0);
      assert.equal(r1.stdout.trim(), '{}');
      let ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectA);
      assert.equal(ctx.conversationId, 'conv-a');

      // 2. Switch to projectB
      const r2 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-b',
        workspacePaths: [projectB],
      }, env);
      assert.equal(r2.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectB);
      assert.equal(ctx.conversationId, 'conv-b');

      // 3. Empty workspacePaths for a conversation NOT in conversation-workspaces.json
      //    -> workspaceRoot null (unbound)
      const r3 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-unbound',
        workspacePaths: [],
      }, env);
      assert.equal(r3.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, null);
      assert.equal(ctx.conversationId, 'conv-unbound');

      // 4. Record conv-a -> projectA in conversation-workspaces.json, then run with empty paths.
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(convMapPath, JSON.stringify({ 'conv-a': projectA }), 'utf8');
      const r4 = runHook('hooks/track-workspace.mjs', {
        conversationId: 'conv-a',
        workspacePaths: [],
      }, env);
      assert.equal(r4.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, projectA);
      assert.equal(ctx.conversationId, 'conv-a');

      // 5. No conversationId at all -> workspaceRoot null
      const r5 = runHook('hooks/track-workspace.mjs', {}, env);
      assert.equal(r5.status, 0);
      ctx = JSON.parse(fs.readFileSync(ctxPath, 'utf8'));
      assert.equal(ctx.workspaceRoot, null);
      assert.equal(ctx.conversationId, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ignores invalid workspace paths even when the conversation has a stored binding', (t) => {
    const tmp = makeTempDir('ws-hook-invalid-');
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const dataDir = path.join(tmp, 'data');
    const store = new WorkstreamStore({ workspaceRoot: path.join(tmp, 'project'), pluginDataDir: dataDir });
    store.initializeProject();
    store.saveState({ active: true, orchestratorConversationId: 'conv-orch' });
    store.updateProfiles({ delegationMode: 'balanced' });
    const ctxPath = path.join(dataDir, 'active-context.json');
    const before = JSON.stringify({ workspaceRoot: store.workspaceRoot, conversationId: 'previous' });
    fs.writeFileSync(ctxPath, before);
    function assertIgnored(workspacePaths: unknown) {
      const result = runHook('hooks/track-workspace.mjs', {
        hookEventName: 'PreInvocation', conversationId: 'conv-orch', workspacePaths,
      }, { WORKSTREAM_DATA_DIR: dataDir });
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), '{}');
      assert.equal(fs.readFileSync(ctxPath, 'utf8'), before);
      assert.equal(fs.existsSync(path.join(dataDir, 'mode-inject-state.json')), false);
    }
    const missing = path.join(tmp, 'missing');
    for (const paths of ['bad', [null], [''], ['relative'], [missing], [hookPath], [path.parse(tmp).root]]) {
      assertIgnored(paths);
    }
    fs.writeFileSync(path.join(dataDir, 'conversation-workspaces.json'), JSON.stringify({ 'conv-orch': missing }));
    assertIgnored([]);
  });

  it('preserves a valid project binding for restricted roots and their symlinks', (t) => {
    const project = makeTempDir('ws-hook-roots-');
    t.after(() => fs.rmSync(project, { recursive: true, force: true }));
    const dataDir = path.join(project, 'data');
    const ctxPath = path.join(dataDir, 'active-context.json');
    function track(conversationId: string, workspacePaths: string[]) {
      const result = runHook('hooks/track-workspace.mjs', {
        hookEventName: 'PreInvocation', conversationId, workspacePaths,
      }, { WORKSTREAM_DATA_DIR: dataDir });
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), '{}');
    }

    // A project directly under os.tmpdir() is allowed even though its parent is blocked.
    assert.equal(isDisallowedWorkspaceRoot(project), false);
    track('previous', [project]);
    const before = fs.readFileSync(ctxPath, 'utf8');
    assert.equal(JSON.parse(before).workspaceRoot, project);

    const link = path.join(project, 'var-link');
    fs.symlinkSync('/var', link, 'dir');
    const tempLink = path.join(project, 'temp-link');
    fs.symlinkSync(fs.realpathSync.native(os.tmpdir()), tempLink, 'dir');
    for (const root of ['/var', '/etc', '/usr', '/tmp', os.homedir(), os.tmpdir(), link, tempLink]) {
      assert.equal(isDisallowedWorkspaceRoot(root), true, root);
      track('other', [root]);
      assert.equal(fs.readFileSync(ctxPath, 'utf8'), before, root);
    }
    fs.writeFileSync(path.join(dataDir, 'conversation-workspaces.json'), JSON.stringify({ other: link }));
    track('other', []);
    assert.equal(fs.readFileSync(ctxPath, 'utf8'), before);

    const child = path.join(tempLink, path.basename(project));
    assert.equal(isDisallowedWorkspaceRoot(child), false);
    track('child', [child]);
    assert.equal(JSON.parse(fs.readFileSync(ctxPath, 'utf8')).workspaceRoot, project);
  });

  it('marks a first conversation without a workspace as unbound instead of allowing cwd fallback', (t) => {
    const tmp = makeTempDir('ws-hook-unbound-');
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    for (const workspacePaths of [[], undefined]) {
      const dataDir = path.join(tmp, workspacePaths ? 'empty' : 'omitted');
      const result = runHook('hooks/track-workspace.mjs', {
        conversationId: 'unbound', workspacePaths,
      }, { WORKSTREAM_DATA_DIR: dataDir });
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), '{}');
      const context = JSON.parse(fs.readFileSync(path.join(dataDir, 'active-context.json'), 'utf8'));
      assert.equal(context.workspaceRoot, null);
      assert.equal(context.conversationId, 'unbound');
      assert.deepEqual(resolveWorkspaceFromActiveContext(readActiveWorkspaceContext(dataDir)), { kind: 'unbound' });
    }
  });

  it('does not create a context on malformed or empty input', () => {
    const tmp = makeTempDir('ws-hook-bad-');
    try {
      const dataDir = path.join(tmp, 'data');
      for (const input of ['not-json{{{', '', 'null', '{}', '{"conversationId":" "}', '{"conversationId":0}']) {
        const result = spawnSync('node', [hookPath], {
          input,
          encoding: 'utf8',
          env: { ...process.env, WORKSTREAM_DATA_DIR: dataDir },
          timeout: 10000,
        });
        assert.equal(result.status, 0);
        assert.equal(result.stdout.trim(), '{}');
        assert.equal(fs.existsSync(path.join(dataDir, 'active-context.json')), false);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
