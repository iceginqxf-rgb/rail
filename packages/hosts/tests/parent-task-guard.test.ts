import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { WorkstreamStore } from '../../core/server/storage.js'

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
})
