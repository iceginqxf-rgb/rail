import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  discoverHostProjectRegistries,
  isTemporaryWorkspacePath,
} from '../../core/server/data-dir.js';
import {
  WorkstreamStore,
  listKnownProjects,
  registerKnownProject,
} from '../../core/server/storage.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

function touch(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[{"workspaceRoot":"/example"}]\n');
}

describe('host project registry discovery and temporary filtering', () => {
  it('recognizes system temporary directories and symlinks into them', (t) => {
    const base = makeDir('ws-data-dir-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    for (const temp of ['/tmp/rail-demo', '/private/tmp/rail-demo', '/var/folders/aa/bb/rail-demo',
      path.join(os.tmpdir(), 'rail-demo')]) {
      assert.equal(isTemporaryWorkspacePath(temp), true, temp);
    }
    assert.equal(isTemporaryWorkspacePath(path.join(base, 'project')), false);
    const link = path.join(base, 'temp-link');
    fs.symlinkSync('/tmp', link, 'dir');
    assert.equal(isTemporaryWorkspacePath(path.join(link, 'project')), true);
  });

  it('skips temporary projects on registration and filters historical records', (t) => {
    const base = makeDir('ws-temp-filter-');
    const tempProject = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-temp-project-')));
    t.after(() => {
      fs.rmSync(base, { recursive: true, force: true });
      fs.rmSync(tempProject, { recursive: true, force: true });
    });
    const data = path.join(base, 'data');
    const tempStore = new WorkstreamStore({ workspaceRoot: tempProject, pluginDataDir: data });
    tempStore.initializeProject('Temp');
    assert.equal(fs.existsSync(path.join(data, 'projects.json')), false);
    assert.deepEqual(listKnownProjects(data), []);

    const validProject = path.join(base, 'real-project');
    fs.mkdirSync(validProject);
    new WorkstreamStore({ workspaceRoot: validProject, pluginDataDir: data }).initializeProject('Real');
    registerKnownProject(data, { workspaceRoot: validProject, title: 'Real' });
    const registryFile = path.join(data, 'projects.json');
    const records = JSON.parse(fs.readFileSync(registryFile, 'utf8')) as Array<{ workspaceRoot: string }>;
    records.push({ workspaceRoot: tempProject });
    records.push({ workspaceRoot: '/tmp/ws-historical' });
    fs.writeFileSync(registryFile, JSON.stringify(records));
    assert.deepEqual(listKnownProjects(data).map(project => project.workspaceRoot), [validProject]);
  });

  it('discovers all four host registries without creating missing ones', (t) => {
    const home = makeDir('ws-host-registries-');
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const expected = [
      path.join(home, '.gemini', 'antigravity', 'plugin_data', 'harness-workstream', 'projects.json'),
      path.join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream', 'projects.json'),
      path.join(home, '.config', 'harness-workstream', 'grok-bot', 'projects.json'),
      path.join(home, '.claude', 'plugins', 'data', 'claude-install', 'projects.json'),
      path.join(home, '.codex', 'plugins', 'data', 'agent-plugins', 'codex-install', 'projects.json'),
    ];
    for (const file of expected) touch(file);
    const missing = path.join(home, '.claude', 'plugins', 'data', 'missing-install');
    const symlinkDir = path.join(home, '.claude', 'plugins', 'data', 'linked-install');
    fs.symlinkSync(path.join(home, '.claude', 'plugins', 'data', 'claude-install'), symlinkDir, 'dir');
    assert.deepEqual(discoverHostProjectRegistries(home), expected.slice().sort());
    assert.equal(fs.existsSync(missing), false);

    const emptyHome = makeDir('ws-host-empty-');
    t.after(() => fs.rmSync(emptyHome, { recursive: true, force: true }));
    assert.deepEqual(discoverHostProjectRegistries(emptyHome), []);
  });
});
