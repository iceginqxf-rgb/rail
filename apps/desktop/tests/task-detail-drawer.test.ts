import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as localMilestones from '../src/shared/local-milestones'
import * as projectViews from '../src/shared/project-views'
import { translate, type MessageKey } from '../src/renderer/src/i18n/core'
import type { LocalTaskRow } from '../src/shared/types'

const componentPath = resolve(__dirname, '../src/renderer/src/components/TaskDetailDrawer.tsx')

interface RenderNode {
  type?: unknown
  props?: Record<string, unknown>
}

function findNode(node: unknown, predicate: (node: RenderNode) => boolean): RenderNode | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findNode(item, predicate)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  const current = node as RenderNode
  if (predicate(current)) return current
  return findNode(current.props?.children, predicate)
}

function makeTask(overrides: Partial<LocalTaskRow> & Pick<LocalTaskRow, 'id' | 'title'>): LocalTaskRow {
  const { id, title, ...rest } = overrides
  return {
    id,
    title,
    status: 'todo',
    priority: 'Medium',
    parentTaskId: null,
    fields: {},
    notes: '',
    stage: null,
    links: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...rest
  }
}

function setup(
  initialTask: LocalTaskRow | null,
  initialTasks: LocalTaskRow[],
  options: { language?: 'zh-CN' } = {}
) {
  let task = initialTask
  let tasks = initialTasks
  const updateLocalTask = vi.fn(async () => task)
  const setTaskParent = vi.fn(async () => task)
  const setActiveTab = vi.fn()
  const onClose = vi.fn()
  const escapeCalls: Array<{ active: boolean; onEscape: () => void; options: unknown }> = []
  const hooks: unknown[] = []
  const effects: Array<{ deps?: unknown[]; cleanup?: () => void }> = []
  let cursor = 0
  let effectCursor = 0
  let pendingEffects: Array<{
    index: number
    effect: () => void | (() => void)
    deps?: unknown[]
  }> = []
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const t = options.language
    ? (key: string) => translate(options.language!, key as MessageKey)
    : (key: string) => key
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        return [hooks[index], (next: unknown) => {
          hooks[index] = typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks[index])
            : next
        }]
      },
      useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
        const index = effectCursor++
        const previous = effects[index]
        const changed = !previous || !deps || !previous.deps ||
          deps.length !== previous.deps.length ||
          deps.some((dep, i) => !Object.is(dep, previous.deps![i]))
        if (changed) pendingEffects.push({ index, effect, deps })
      },
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { X: 'X' },
    '../../../shared/project-views': projectViews,
    '../../../shared/local-milestones': localMilestones,
    '../hooks/useEscapeLayer': {
      useEscapeLayer: (active: boolean, onEscape: () => void, options?: unknown) => {
        escapeCalls.push({ active, onEscape, options })
      }
    },
    '../i18n': {
      useI18n: () => ({ t, resolvedLanguage: options.language ?? 'en-US' })
    },
    '../store/useRailStore': {
      useRailStore: () => ({ updateLocalTask, setTaskParent, setActiveTab })
    },
    './StatusIcons': {
      StatusIcon: 'StatusIcon',
      formatShortDate: (iso: string) => iso.slice(0, 10)
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: { setTimeout: () => 0, clearTimeout: () => {} }
  }
  vm.runInNewContext(
    transpileModule(readFileSync(componentPath, 'utf8'), {
      compilerOptions: {
        target: ScriptTarget.ES2022,
        module: ModuleKind.CommonJS,
        jsx: JsxEmit.ReactJSX
      }
    }).outputText,
    sandbox
  )
  const Drawer = (sandbox.exports as {
    TaskDetailDrawer: (input: Record<string, unknown>) => unknown
  }).TaskDetailDrawer
  const render = () => {
    cursor = 0
    effectCursor = 0
    pendingEffects = []
    const tree = Drawer({ task, tasks, workspaceRoot: '/ws', workstreamId: 'ws_a', onClose })
    for (const pending of pendingEffects) {
      const previous = effects[pending.index]
      if (typeof previous?.cleanup === 'function') previous.cleanup()
      const cleanup = pending.effect()
      effects[pending.index] = {
        deps: pending.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined
      }
    }
    return tree
  }
  const setProps = (nextTask: LocalTaskRow | null, nextTasks: LocalTaskRow[] = tasks) => {
    task = nextTask
    tasks = nextTasks
  }
  return { render, setProps, updateLocalTask, setTaskParent, setActiveTab, onClose, escapeCalls }
}

describe('TaskDetailDrawer', () => {
  it('renders as an escape-stack modal with a borderless popover surface', () => {
    const task = makeTask({ id: 'T1', title: 'Old title' })
    const { render, onClose, escapeCalls } = setup(task, [task])
    const tree = render()
    const dialog = findNode(tree, (node) => node.props?.role === 'dialog')
    expect(dialog).toBeTruthy()
    expect(dialog!.props?.['aria-modal']).toBe('true')
    const className = String(dialog!.props?.className ?? '')
    expect(className).toContain('shadow-[var(--shadow-popover)]')
    expect(className).not.toMatch(/(^|\s)border(\s|-|$)/)
    expect(escapeCalls).toHaveLength(1)
    expect(escapeCalls[0]).toMatchObject({ active: true, options: { isModal: true } })
    escapeCalls[0].onEscape()
    expect(onClose).toHaveBeenCalled()
  })

  it('saves title changes through updateLocalTask', async () => {
    const task = makeTask({ id: 'T1', title: 'Old title' })
    const { render, updateLocalTask, onClose } = setup(task, [task])
    let tree = render()
    const titleInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'New title' }
    })
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      title: 'New title'
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('moves a task under another milestone in a single updateLocalTask call', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Child' })
    const { render, updateLocalTask, setTaskParent } = setup(task, [milestone, task])
    let tree = render()
    const select = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    ;(select.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'M1' }
    })
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(setTaskParent).not.toHaveBeenCalled()
    expect(updateLocalTask).toHaveBeenCalledTimes(1)
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      parentTaskId: 'M1'
    })
  })

  it('unbinds from a milestone and marks it as one in a single updateLocalTask call', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Child', parentTaskId: 'M1' })
    const { render, updateLocalTask, setTaskParent, onClose } = setup(task, [milestone, task])
    let tree = render()
    const select = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    ;(select.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' }
    })
    tree = render()
    const checkbox = findNode(tree, (node) => node.props?.id === 'task-milestone-T1')!
    ;(checkbox.props?.onChange as (event: { target: { checked: boolean } }) => void)({
      target: { checked: true }
    })
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(setTaskParent).not.toHaveBeenCalled()
    expect(updateLocalTask).toHaveBeenCalledTimes(1)
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      milestone: true,
      parentTaskId: null
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('lets a childless explicit milestone be unmarked', async () => {
    const task = makeTask({ id: 'M1', title: 'Explicit milestone', fields: { milestone: true } })
    const { render, updateLocalTask, setTaskParent, onClose } = setup(task, [task])
    let tree = render()
    const checkbox = findNode(tree, (node) => node.props?.id === 'task-milestone-M1')!
    expect(checkbox.props?.disabled).toBe(false)
    ;(checkbox.props?.onChange as (event: { target: { checked: boolean } }) => void)({
      target: { checked: false }
    })
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'M1',
      milestone: false
    })
    expect(setTaskParent).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('syncs external parent changes and does not submit a stale parent on a title-only save', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Child', parentTaskId: 'M1' })
    const { render, setProps, updateLocalTask } = setup(task, [milestone, task])
    let tree = render()
    const initialSelect = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    expect(initialSelect.props?.value).toBe('M1')

    // The parent link changed externally without an updatedAt bump.
    const detached = makeTask({ ...task, parentTaskId: null })
    setProps(detached, [milestone, detached])
    tree = render()
    tree = render()
    const syncedSelect = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    expect(syncedSelect.props?.value).toBe('')

    const titleInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'New title' }
    })
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      title: 'New title'
    })
  })

  it('keeps a user-edited parent when the task updates externally', async () => {
    const m1 = makeTask({ id: 'M1', title: 'Milestone One', fields: { milestone: true } })
    const m2 = makeTask({ id: 'M2', title: 'Milestone Two', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Child', parentTaskId: 'M1' })
    const { render, setProps, updateLocalTask } = setup(task, [m1, m2, task])
    let tree = render()
    const select = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    ;(select.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'M2' }
    })
    tree = render()

    const external = makeTask({ ...task, parentTaskId: null, updatedAt: '2026-01-03T00:00:00.000Z' })
    setProps(external, [m1, m2, external])
    tree = render()
    tree = render()
    const keptSelect = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    expect(keptSelect.props?.value).toBe('M2')

    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).toHaveBeenCalledTimes(1)
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      parentTaskId: 'M2'
    })
  })

  it('renders translated status, priority and parent validation messages in Chinese', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Child' })
    const { render, setProps, updateLocalTask } = setup(task, [milestone, task], { language: 'zh-CN' })
    let tree = render()

    expect(findNode(tree, (node) => node.type === 'option' && node.props?.children === '待规划')).toBeTruthy()
    expect(findNode(tree, (node) => node.type === 'option' && node.props?.children === '进行中')).toBeTruthy()
    expect(findNode(tree, (node) => node.type === 'option' && node.props?.children === '已完成')).toBeTruthy()
    expect(findNode(tree, (node) => node.type === 'option' && node.props?.children === 'Backlog')).toBeNull()
    const priorityOptions = ['Urgent', 'High', 'Medium', 'Low'].map((value) =>
      findNode(tree, (node) => node.type === 'option' && node.props?.value === value)
    )
    expect(priorityOptions.map((option) => option?.props?.children)).toEqual(['紧急', '高', '中', '低'])

    const parentSelect = findNode(tree, (node) => node.props?.['aria-label'] === '所属里程碑')!
    ;(parentSelect.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'M1' }
    })
    tree = render()
    setProps(task, [task])
    tree = render()
    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    tree = render()
    expect(findNode(tree, (node) => node.props?.children === '找不到父级任务。')).toBeTruthy()
    expect(findNode(tree, (node) => node.props?.children === 'Parent task not found.')).toBeNull()
    expect(updateLocalTask).not.toHaveBeenCalled()
  })

  it('keeps unsaved drafts while syncing untouched fields on external refresh', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const task = makeTask({ id: 'T1', title: 'Original', notes: 'Old notes', parentTaskId: 'M1' })
    const { render, setProps, updateLocalTask } = setup(task, [milestone, task])
    let tree = render()
    const titleInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Draft title' }
    })
    tree = render()
    const notesInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.notes')!
    ;(notesInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Draft notes' }
    })
    tree = render()

    const refreshed = makeTask({
      ...task,
      title: 'External title',
      notes: 'External notes',
      status: 'in_progress',
      parentTaskId: null,
      updatedAt: '2026-01-03T00:00:00.000Z'
    })
    setProps(refreshed, [milestone, refreshed])
    tree = render()
    tree = render()

    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')?.props?.value
    ).toBe('Draft title')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.notes')?.props?.value
    ).toBe('Draft notes')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'properties.status')?.props?.value
    ).toBe('in_progress')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')?.props?.value
    ).toBe('')

    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      taskId: 'T1',
      title: 'Draft title',
      notes: 'Draft notes'
    })
  })

  it('resets the full form only when switching to another task id', () => {
    const first = makeTask({ id: 'T1', title: 'First task', notes: 'First notes' })
    const second = makeTask({ id: 'T2', title: 'Second task', notes: 'Second notes', status: 'done' })
    const { render, setProps } = setup(first, [first, second])
    let tree = render()
    const titleInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Unsaved first draft' }
    })
    tree = render()

    setProps(second, [first, second])
    tree = render()
    tree = render()
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')?.props?.value
    ).toBe('Second task')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.notes')?.props?.value
    ).toBe('Second notes')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'properties.status')?.props?.value
    ).toBe('done')
  })

  it('locks the milestone flag and explains why when the task has children', () => {
    const milestone = makeTask({ id: 'M1', title: 'Implicit milestone', fields: { milestone: true } })
    const child = makeTask({ id: 'C1', title: 'Child', parentTaskId: 'M1' })
    const { render } = setup(milestone, [milestone, child])
    const tree = render()
    const checkbox = findNode(tree, (node) => node.props?.id === 'task-milestone-M1')!
    expect(checkbox.props?.disabled).toBe(true)
    const select = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    expect(select.props?.disabled).toBe(true)
    expect(findNode(tree, (node) => node.props?.children === 'taskDrawer.milestoneHasChildrenHint')).toBeTruthy()
  })

  it('resets drafts and parent selection when a deleted task ID is reused by a new task', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const original = makeTask({
      id: 'T1',
      title: 'Original task',
      notes: 'Old notes',
      parentTaskId: 'M1',
      createdAt: '2026-01-01T00:00:00.000Z'
    })
    const { render, setProps, updateLocalTask, onClose } = setup(original, [milestone, original])
    let tree = render()
    const titleInput = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Stale draft' }
    })
    tree = render()
    const parentSelect = findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    ;(parentSelect.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' }
    })
    tree = render()

    const reused = makeTask({
      id: 'T1',
      title: 'Reused task',
      notes: 'Fresh notes',
      status: 'done',
      parentTaskId: null,
      createdAt: '2026-12-01T00:00:00.000Z'
    })
    setProps(reused, [milestone, reused])
    tree = render()
    tree = render()
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')?.props?.value
    ).toBe('Reused task')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.notes')?.props?.value
    ).toBe('Fresh notes')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'properties.status')?.props?.value
    ).toBe('done')
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')?.props?.value
    ).toBe('')

    const form = findNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(updateLocalTask).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('renders nothing when the current task is removed from the latest task list', () => {
    const task = makeTask({ id: 'T1', title: 'Task' })
    const { render, setProps } = setup(task, [task])
    expect(render()).toBeTruthy()
    setProps(null, [])
    expect(render()).toBeNull()
  })
})
