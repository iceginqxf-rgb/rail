import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { WorkstreamStore } from '../../core/server/storage.js';
import { invalidateCliCache, WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';

it('starts the named CLI with one of its own models', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-model-'));
  const cli = path.join(root, 'fake-codex.mjs');
  fs.writeFileSync(cli, '');
  // The default CLI has to be installed, or its model is replaced before the lookup.
  const detectDroid = WORKER_ADAPTERS.droid.detect.bind(WORKER_ADAPTERS.droid);
  t.mock.method(WORKER_ADAPTERS.droid, 'detect', () => ({ ...detectDroid(), available: true }));
  const detect = WORKER_ADAPTERS.codex.detect.bind(WORKER_ADAPTERS.codex);
  t.mock.method(WORKER_ADAPTERS.codex, 'detect', () => ({
    ...detect(), available: true, modelOptions: [{ id: 'codex-first', label: 'First' }],
  }));
  const build = WORKER_ADAPTERS.codex.buildStartCommand.bind(WORKER_ADAPTERS.codex);
  const started: string[][] = [];
  t.mock.method(WORKER_ADAPTERS.codex, 'buildStartCommand', (params: Parameters<typeof build>[0]) => {
    const spec = build(params);
    started.push(spec.args);
    return { ...spec, command: process.execPath, args: [cli] };
  });
  invalidateCliCache();
  t.after(() => {
    invalidateCliCache();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(root, 'data') });
  store.initializeProject();
  store.updateProfiles({ defaultProfile: { provider: 'droid', model: 'droid-only', reasoningEffort: 'high' } });
  const task = store.createTask({ title: 'Research' });
  const runner = new WorkerRunner(store);
  const spawn = (model?: string) => new Promise<string>((resolve, reject) => {
    // The second status change comes when the fake CLI has exited.
    let changes = 0;
    let chosen = '';
    runner.spawnWorker({
      taskId: task.id, title: 'r', prompt: 'p', role: 'research', provider: 'codex', model,
      onStatusChange: () => { if (++changes === 2) resolve(chosen); },
    }).then((meta) => { chosen = meta.model; }, reject);
  });

  assert.equal(await spawn(), 'codex-first');
  assert.equal(await spawn('codex-asked'), 'codex-asked');
  store.updateProfiles({ roleOverrides: { research: { provider: 'codex', model: 'codex-saved', reasoningEffort: 'low' } } });
  assert.equal(await spawn(), 'codex-saved');
  assert.deepEqual(started.map((args) => args[args.indexOf('-m') + 1]), ['codex-first', 'codex-asked', 'codex-saved']);
});
