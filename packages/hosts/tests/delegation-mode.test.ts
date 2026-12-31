import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readGlobalProfiles, updateGlobalProfiles, WorkstreamStore } from '../../core/server/storage.js';

const hookPath = path.resolve(import.meta.dirname, '..', 'hooks', 'track-workspace.mjs');

function withTempDir(prefix: string, run: (tmp: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    run(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe('delegationMode persistence', () => {
  it('isolates projects and ignores newer legacy mirrors', () => {
    withTempDir('ws-mode-store-', (tmp) => {
      const dataDir = path.join(tmp, 'plugin-data');
      const open = (name: string) => {
        const store = new WorkstreamStore({
          workspaceRoot: path.join(tmp, name),
          pluginDataDir: dataDir,
        });
        store.initializeProject(name);
        return store;
      };
      const storeA = open('project-a');
      const storeB = open('project-b');

      const legacy = path.join(storeB.workstreamDir, 'worker-profiles.json');
      const contents = JSON.stringify({ ...storeB.getProfiles(), delegationMode: 'balanced',
        uiLanguage: 'ja', updatedAt: '2099-01-01T00:00:00Z' });
      fs.writeFileSync(legacy, contents);
      assert.equal(storeB.getProfiles().delegationMode, 'default');
      assert.equal(storeB.getProfiles().uiLanguage, 'auto');
      storeA.updateProfiles({ delegationMode: 'extreme' });
      assert.equal(readGlobalProfiles(dataDir).delegationMode, 'default');
      assert.equal(storeB.getProfiles().delegationMode, 'default');
      storeB.updateProfiles({ autoNotifyOrchestrator: false });
      assert.equal(storeB.getProfiles().delegationMode, 'default');
      assert.equal(fs.readFileSync(legacy, 'utf8'), contents);
      assert.equal(fs.existsSync(path.join(dataDir, 'profiles.json')), false);
      assert.equal(storeA.getProfiles().delegationMode, 'extreme');
    });
  });

  it('updateGlobalProfiles writes the mode without a bound project', () => {
    withTempDir('ws-mode-unbound-', (dataDir) => {
      assert.equal(
        updateGlobalProfiles(dataDir, { delegationMode: 'balanced' }).delegationMode,
        'balanced'
      );
      updateGlobalProfiles(dataDir, { uiLanguage: 'ja' });
      assert.equal(readGlobalProfiles(dataDir).delegationMode, 'balanced');
    });
  });
});

describe('track-workspace hook delegation mode injection', () => {
  function setup(tmp: string) {
    const dataDir = path.join(tmp, 'plugin-data');
    const workspaceRoot = path.join(tmp, 'project');
    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: dataDir });
    store.initializeProject('project');
    store.saveState({ active: true, orchestratorConversationId: 'conv-orch' });

    const run = (payload: Record<string, unknown> = {}) => {
      const result = spawnSync('node', [hookPath], {
        input: JSON.stringify({
          conversationId: 'conv-orch',
          workspacePaths: [workspaceRoot],
          hookEventName: 'PreInvocation',
          invocationNum: 0,
          ...payload,
        }),
        encoding: 'utf8',
        env: { ...process.env, WORKSTREAM_DATA_DIR: dataDir, PLUGIN_DATA: path.join(tmp, 'other') },
        timeout: 10_000,
      });
      assert.equal(result.status, 0);
      return JSON.parse(result.stdout);
    };
    const injected = () => {
      const file = path.join(dataDir, 'mode-inject-state.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    };
    const messageOf = (out: { injectSteps: Array<{ systemMessage: { systemMessage: string } }> }) => {
      assert.deepEqual(Object.keys(out), ['injectSteps']);
      assert.equal(out.injectSteps.length, 1);
      return out.injectSteps[0].systemMessage.systemMessage;
    };
    return { dataDir, store, run, injected, messageOf };
  }

  it('injects once per mode change and clears the record on default', () => {
    withTempDir('ws-mode-hook-', (tmp) => {
      const { store, run, injected, messageOf } = setup(tmp);

      assert.deepEqual(run(), {});

      store.updateProfiles({ delegationMode: 'balanced' });
      const balanced = messageOf(run());
      assert.match(balanced, /^Workstream Orchestration Mode: balanced\./);
      assert.equal(balanced.split('\n').length, 3);
      assert.deepEqual(run(), {});
      assert.deepEqual(injected(), { 'conv-orch': { workstreamDir: store.workstreamDir, mode: 'balanced' } });

      store.updateProfiles({ delegationMode: 'extreme' });
      const extreme = messageOf(run());
      assert.match(extreme, /^Workstream Orchestration Mode: extreme\./);
      assert.equal(extreme.split('\n').length, 3);
      assert.deepEqual(run(), {});

      store.updateProfiles({ delegationMode: 'default' });
      assert.deepEqual(run(), {});
      assert.deepEqual(injected(), {});

      // The cleared record lets the same mode inject again.
      store.updateProfiles({ delegationMode: 'extreme' });
      assert.equal(messageOf(run()), extreme);
    });
  });

  it('honors explicit default and falls back per field on missing or damaged profiles', () => {
    withTempDir('ws-mode-template-', (tmp) => {
      const { store, dataDir, run, messageOf } = setup(tmp);
      fs.writeFileSync(path.join(dataDir, 'profiles.json'), JSON.stringify({ delegationMode: 'extreme' }));
      for (const raw of [null, '{', '{}', '{"delegationMode":"invalid"}']) {
        if (raw !== null) fs.writeFileSync(store.profilesPath, raw);
        assert.equal(store.getProfiles().delegationMode, 'extreme');
        assert.match(messageOf(run()), /extreme/);
        store.updateProfiles({ delegationMode: 'default' });
        assert.equal(store.getProfiles().delegationMode, 'default');
        assert.deepEqual(run(), {});
      }
      fs.writeFileSync(store.profilesPath, '{');
      fs.writeFileSync(path.join(dataDir, 'profiles.json'), '{');
      assert.equal(store.getProfiles().delegationMode, 'default');
      assert.deepEqual(run(), {});
      assert.throws(() => store.updateProfiles({ uiLanguage: 'ja' }));
      assert.equal(fs.readFileSync(path.join(dataDir, 'profiles.json'), 'utf8'), '{');
    });
  });

  it('matches the exact conversation and directory and skips ambiguous roots', () => {
    withTempDir('ws-mode-roots-', (tmp) => {
      const { store, dataDir, run, messageOf } = setup(tmp);
      const other = new WorkstreamStore({ workspaceRoot: path.join(tmp, 'b'), pluginDataDir: dataDir });
      other.initializeProject();
      other.saveState({ active: true, orchestratorConversationId: 'other' });
      store.updateProfiles({ delegationMode: 'balanced' });
      other.updateProfiles({ delegationMode: 'extreme' });
      const roots = [other.workspaceRoot, store.workspaceRoot];
      fs.writeFileSync(path.join(dataDir, 'mode-inject-state.json'), '{"conv-orch":"balanced"}');
      assert.deepEqual(run({ workspacePaths: [other.workspaceRoot] }), {});
      assert.match(messageOf(run({ workspacePaths: roots })), /balanced/);
      assert.match(messageOf(run({ workspacePaths: roots, conversationId: 'other' })), /extreme/);
      other.updateProfiles({ delegationMode: 'balanced' });
      assert.match(messageOf(run({ workspacePaths: roots, conversationId: 'other' })), /balanced/);
      other.saveState({ active: true, orchestratorConversationId: 'conv-orch' });
      assert.deepEqual(run({ workspacePaths: roots }), {});
      assert.match(messageOf(run({ workspacePaths: [other.workspaceRoot] })), /balanced/);
      fs.rmSync(path.join(dataDir, 'active-orchestrators.json'));
      fs.writeFileSync(path.join(dataDir, 'conversation-workspaces.json'),
        JSON.stringify({ 'conv-orch': store.workspaceRoot }));
      assert.match(messageOf(run({ workspacePaths: [] })), /balanced/);
    });
  });

  it('treats an omitted invocationNum as 0', () => {
    withTempDir('ws-mode-zero-', (tmp) => {
      const { store, run, messageOf } = setup(tmp);
      store.updateProfiles({ delegationMode: 'balanced' });
      assert.match(messageOf(run({ invocationNum: undefined })), /balanced/);
    });
  });

  it('stays silent for later invocations, other events, and inactive conversations', () => {
    withTempDir('ws-mode-quiet-', (tmp) => {
      const { store, run, injected } = setup(tmp);
      store.updateProfiles({ delegationMode: 'balanced' });

      assert.deepEqual(run({ invocationNum: 1 }), {});
      assert.deepEqual(run({ hookEventName: 'SessionStart' }), {});
      assert.deepEqual(run({ conversationId: 'conv-other' }), {});
      store.saveState({ active: false });
      assert.deepEqual(run(), {});
      assert.deepEqual(injected(), {});
    });
  });

  it('finds the workstream through active-orchestrators.json without workspacePaths', () => {
    withTempDir('ws-mode-registry-', (tmp) => {
      const { store, run, messageOf } = setup(tmp);
      store.updateProfiles({ delegationMode: 'balanced' });
      assert.match(messageOf(run({ workspacePaths: [] })), /balanced/);
    });
  });
});
