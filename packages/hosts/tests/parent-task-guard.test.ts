import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { WorkstreamStore } from '../../core/server/storage.js'

const HOSTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STORAGE_MODULE_URL = new URL('../../core/server/storage.ts', import.meta.url).href

function spawnStoreScript(script: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: HOSTS_DIR,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => { stdout += chunk })
  child.stderr.on('data', (chunk: string) => { stderr += chunk })
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
  return { child, done }
}

async function waitForFile(file: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${path.basename(file)}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function parseOutput(stdout: string): Record<string, unknown> {
  const line = stdout.trim().split('\n').filter(Boolean).pop()
  assert.ok(line, `Missing child output: ${stdout}`)
  return JSON.parse(line) as Record<string, unknown>
}

function makeStore(): { store: WorkstreamStore; cleanup: () => void } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-parent-guard-'))
  const store = new WorkstreamStore({ workspaceRoot: tmp, pluginDataDir: path.join(tmp, 'data') })
  return {
    store,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true })
  }
}

describe('local task parent guards', () => {
  it('rejects self-parenting and ancestor cycles', () => {
    const { store, cleanup } = makeStore()
    try {
      assert.throws(
        () => store.createTask({ id: 'TASK-1', title: 'Self', parentTaskId: 'TASK-1' }),
        /cannot be its own parent/
      )
      store.createTask({ id: 'TASK-1', title: 'Parent' })
      store.createTask({ id: 'TASK-2', title: 'Child', parentTaskId: 'TASK-1' })
      assert.throws(
        () => store.updateTask('TASK-1', { parentTaskId: 'TASK-2' }),
        /create a parent cycle/
      )
      assert.equal(store.readTask('TASK-1')?.parentTaskId ?? null, null)
      assert.equal(store.readTask('TASK-2')?.parentTaskId, 'TASK-1')
    } finally {
      cleanup()
    }
  })

  it('forbids nested milestones and parenting a task that already has children', () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'TASK-1', title: 'Milestone' })
      store.createTask({ id: 'TASK-2', title: 'Child', parentTaskId: 'TASK-1' })
      assert.throws(
        () => store.createTask({ title: 'Grandchild', parentTaskId: 'TASK-2' }),
        /Milestones cannot be nested/
      )
      store.createTask({ id: 'TASK-3', title: 'Other milestone' })
      assert.throws(
        () => store.updateTask('TASK-1', { parentTaskId: 'TASK-3' }),
        /has child tasks and cannot belong to parent/
      )
      assert.equal(store.readTask('TASK-1')?.parentTaskId ?? null, null)
    } finally {
      cleanup()
    }
  })

  it('keeps explicit milestones from becoming nested children', () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'M1', title: 'Parent milestone', fields: { milestone: true } })
      store.createTask({ id: 'M2', title: 'Child milestone', fields: { milestone: true } })
      assert.throws(
        () => store.updateTask('M2', { parentTaskId: 'M1' }),
        /Milestones cannot be nested/
      )
      store.createTask({ id: 'TASK-2', title: 'Plain child', parentTaskId: 'M1' })
      assert.throws(
        () => store.updateTask('TASK-2', { fields: { milestone: true } }),
        /Milestones cannot be nested/
      )
      store.createTask({ id: 'M3', title: 'Combined milestone' })
      assert.throws(
        () => store.updateTask('M3', { fields: { milestone: true }, parentTaskId: 'M1' }),
        /Milestones cannot be nested/
      )
      const attached = store.updateTask('M3', {
        fields: { milestone: false },
        parentTaskId: 'M1'
      })
      assert.equal(attached.parentTaskId, 'M1')
      assert.notEqual(attached.fields?.milestone, true)
    } finally {
      cleanup()
    }
  })

  it('does not exempt native tasks linked to a GitHub Issue from nested guards', () => {
    const { store, cleanup } = makeStore()
    const issue = (number: number) => ({
      owner: 'org',
      repo: 'r',
      number,
      url: `https://github.com/org/r/issues/${number}`
    })
    try {
      store.createTask({ id: 'PARENT', title: 'Linked parent' })
      store.updateTask('PARENT', { githubIssue: issue(1) })
      store.createTask({ id: 'CHILD', title: 'Linked child', parentTaskId: 'PARENT' })
      store.updateTask('CHILD', { githubIssue: issue(2) })
      assert.throws(
        () => store.createTask({ title: 'Grandchild', parentTaskId: 'CHILD' }),
        /Milestones cannot be nested/
      )
      store.createTask({ id: 'OTHER-M', title: 'Other milestone', fields: { milestone: true } })
      store.updateTask('OTHER-M', { githubIssue: issue(3) })
      assert.throws(
        () => store.updateTask('OTHER-M', { parentTaskId: 'PARENT' }),
        /Milestones cannot be nested/
      )
      assert.throws(
        () => store.updateTask('CHILD', { fields: { milestone: true } }),
        /Milestones cannot be nested/
      )
      assert.equal(store.readTask('OTHER-M')?.parentTaskId ?? null, null)
      assert.notEqual(store.readTask('CHILD')?.fields?.milestone, true)
    } finally {
      cleanup()
    }
  })

  it('allows unbinding a parent and marking the task as a milestone in one update', () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'PARENT-M', title: 'Parent milestone', fields: { milestone: true } })
      store.createTask({ id: 'TASK-2', title: 'Child', parentTaskId: 'PARENT-M' })
      store.updateTask('TASK-2', {
        githubIssue: { owner: 'org', repo: 'r', number: 2, url: 'https://github.com/org/r/issues/2' }
      })
      const updated = store.updateTask('TASK-2', {
        parentTaskId: null,
        fields: { milestone: true }
      })
      assert.equal(updated.parentTaskId, null)
      assert.equal(updated.fields?.milestone, true)
    } finally {
      cleanup()
    }
  })

  it('rejects cross-source parents and clears child parent links when a parent is deleted', () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'TASK-1', title: 'Native parent' })
      assert.throws(
        () => store.createTask({
          id: 'TASK-2',
          title: 'GitHub child',
          taskSource: 'github_project',
          parentTaskId: 'TASK-1'
        }),
        /must share one task source/
      )
      store.createTask({ id: 'TASK-2', title: 'Local child', parentTaskId: 'TASK-1' })
      store.createTask({ id: 'TASK-3', title: 'Second child', parentTaskId: 'TASK-1' })
      const result = store.deleteTask('TASK-1')
      assert.equal(result.deleted, true)
      assert.equal(store.readTask('TASK-1'), null)
      assert.equal(store.readTask('TASK-2')?.parentTaskId ?? null, null)
      assert.equal(store.readTask('TASK-3')?.parentTaskId ?? null, null)
    } finally {
      cleanup()
    }
  })

  it('normalizes mixed-case parent references and rejects mixed-case cycles', () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'TASK-1', title: 'Parent' })
      const child = store.createTask({ id: 'TASK-2', title: 'Child', parentTaskId: 'task-1' })
      assert.equal(child.parentTaskId, 'TASK-1')
      assert.equal(store.readTask('TASK-2')?.parentTaskId, 'TASK-1')
      assert.throws(
        () => store.updateTask('TASK-1', { parentTaskId: 'task-1' }),
        /cannot be its own parent/
      )
      assert.throws(
        () => store.updateTask('task-1', { parentTaskId: 'TASK-2' }),
        /create a parent cycle/
      )
      assert.equal(store.readTask('TASK-1')?.parentTaskId ?? null, null)
      assert.equal(store.readTask('TASK-2')?.parentTaskId, 'TASK-1')
    } finally {
      cleanup()
    }
  })

  it('clears mixed-case child parent links and refreshes their updatedAt when deleting a parent', async () => {
    const { store, cleanup } = makeStore()
    try {
      store.createTask({ id: 'TASK-1', title: 'Parent' })
      store.createTask({ id: 'TASK-2', title: 'Child', parentTaskId: 'TASK-1' })
      const childPath = store.taskJsonPath('TASK-2')
      const legacyChild = JSON.parse(fs.readFileSync(childPath, 'utf8')) as Record<string, unknown>
      legacyChild.parentTaskId = 'task-1'
      legacyChild.updatedAt = '2026-01-01T00:00:00.000Z'
      fs.writeFileSync(childPath, JSON.stringify(legacyChild, null, 2))
      await new Promise((resolve) => setTimeout(resolve, 5))
      const result = store.deleteTask('task-1')
      assert.equal(result.deleted, true)
      assert.equal(store.readTask('TASK-1'), null)
      const child = store.readTask('TASK-2')
      assert.equal(child?.parentTaskId ?? null, null)
      assert.notEqual(child?.updatedAt, '2026-01-01T00:00:00.000Z')
    } finally {
      cleanup()
    }
  })

  it('serializes concurrent parent assignments across store processes without creating a cycle', async () => {
    const { store, cleanup } = makeStore()
    const marker = path.join(store.workspaceRoot, 'race-parent.marker')
    const ready = path.join(store.workspaceRoot, 'race-parent.ready')
    try {
      store.createTask({ id: 'A', title: 'Task A' })
      store.createTask({ id: 'B', title: 'Task B' })
      const config = JSON.stringify({
        workspaceRoot: store.workspaceRoot,
        pluginDataDir: store.pluginDataDir
      })
      const waiter = spawnStoreScript(`
        import fs from 'node:fs';
        import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
        const store = new WorkstreamStore(${config});
        fs.writeFileSync(${JSON.stringify(ready)}, '1');
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(${JSON.stringify(marker)})) {
          if (Date.now() > deadline) throw new Error('marker timeout');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
        try {
          const task = store.updateTask('B', { parentTaskId: 'A' });
          console.log(JSON.stringify({ ok: true, parentTaskId: task.parentTaskId }));
        } catch (error) {
          console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
      `)
      await waitForFile(ready)
      const actor = spawnStoreScript(`
        import fs from 'node:fs';
        import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
        const store = new WorkstreamStore(${config});
        const original = fs.writeFileSync;
        let delayed = false;
        fs.writeFileSync = (file, data, ...rest) => {
          if (!delayed && String(file).includes(${JSON.stringify(path.join('tasks', 'A', 'task.json'))})) {
            delayed = true;
            original(${JSON.stringify(marker)}, '1');
            const until = Date.now() + 450;
            while (Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          return original(file, data, ...rest);
        };
        try {
          const task = store.updateTask('A', { parentTaskId: 'B' });
          console.log(JSON.stringify({ ok: true, parentTaskId: task.parentTaskId }));
        } catch (error) {
          console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
      `)
      const [waiterResult, actorResult] = await Promise.all([waiter.done, actor.done])
      assert.equal(actorResult.code, 0, actorResult.stderr)
      assert.equal(waiterResult.code, 0, waiterResult.stderr)
      const actorOut = parseOutput(actorResult.stdout)
      const waiterOut = parseOutput(waiterResult.stdout)
      assert.equal(actorOut.ok, true)
      assert.equal(waiterOut.ok, false)
      assert.match(String(waiterOut.error), /cycle/)
      const finalStore = new WorkstreamStore({
        workspaceRoot: store.workspaceRoot,
        pluginDataDir: store.pluginDataDir
      })
      assert.equal(finalStore.readTask('A')?.parentTaskId, 'B')
      assert.equal(finalStore.readTask('B')?.parentTaskId ?? null, null)
    } finally {
      cleanup()
    }
  })

  it('serializes deleting a parent against attaching a child so no dangling parent remains', async () => {
    const { store, cleanup } = makeStore()
    const marker = path.join(store.workspaceRoot, 'race-delete.marker')
    const ready = path.join(store.workspaceRoot, 'race-delete.ready')
    try {
      store.createTask({ id: 'P', title: 'Parent' })
      store.createTask({ id: 'C', title: 'Child' })
      const config = JSON.stringify({
        workspaceRoot: store.workspaceRoot,
        pluginDataDir: store.pluginDataDir
      })
      const waiter = spawnStoreScript(`
        import fs from 'node:fs';
        import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
        const store = new WorkstreamStore(${config});
        fs.writeFileSync(${JSON.stringify(ready)}, '1');
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(${JSON.stringify(marker)})) {
          if (Date.now() > deadline) throw new Error('marker timeout');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
        try {
          const task = store.updateTask('C', { parentTaskId: 'P' });
          console.log(JSON.stringify({ ok: true, parentTaskId: task.parentTaskId }));
        } catch (error) {
          console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
      `)
      await waitForFile(ready)
      const actor = spawnStoreScript(`
        import fs from 'node:fs';
        import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
        const store = new WorkstreamStore(${config});
        const original = fs.rmSync;
        let delayed = false;
        fs.rmSync = (target, ...rest) => {
          if (!delayed && String(target).includes(${JSON.stringify(path.join('tasks', 'P'))})) {
            delayed = true;
            fs.writeFileSync(${JSON.stringify(marker)}, '1');
            const until = Date.now() + 450;
            while (Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          return original(target, ...rest);
        };
        try {
          const result = store.deleteTask('P');
          console.log(JSON.stringify({ ok: true, deleted: result.deleted }));
        } catch (error) {
          console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
      `)
      const [waiterResult, actorResult] = await Promise.all([waiter.done, actor.done])
      assert.equal(actorResult.code, 0, actorResult.stderr)
      assert.equal(waiterResult.code, 0, waiterResult.stderr)
      const actorOut = parseOutput(actorResult.stdout)
      const waiterOut = parseOutput(waiterResult.stdout)
      assert.equal(actorOut.ok, true)
      assert.equal(waiterOut.ok, false)
      assert.match(String(waiterOut.error), /not found/)
      const finalStore = new WorkstreamStore({
        workspaceRoot: store.workspaceRoot,
        pluginDataDir: store.pluginDataDir
      })
      assert.equal(finalStore.readTask('P'), null)
      assert.equal(finalStore.readTask('C')?.parentTaskId ?? null, null)
    } finally {
      cleanup()
    }
  })
})
