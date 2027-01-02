import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as localMilestones from '../src/shared/local-milestones'
import * as projectViews from '../src/shared/project-views'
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

function setup(task: LocalTaskRow, tasks: LocalTaskRow[]) {
  const updateLocalTask = vi.fn(async () => task)
  const setTaskParent = vi.fn(async () => task)
  const setActiveTab = vi.fn()
  const onClose = vi.fn()
  const escapeCalls: Array<{ active: boolean; onEscape: () => void; options: unknown }> = []
  const hooks: unknown[] = []
  let cursor = 0
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        return [hooks[index], (next: unknown) => { hooks[index] = next }]
      },
      useEffect: () => {},
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { X: 'X' },
    '../../../shared/project-views': projectViews,
    '../../../shared/local-milestones': localMilestones,
    '../hooks/useEscapeLayer': {
      useEscapeLayer: (active: boolean, onEscape: () => void, options: unknown) => {
        escapeCalls.push({ active, onEscape, options })
      }
    },
    '../i18n': { useI18n: () => ({ t: (key: string) => key, resolvedLanguage: 'en-US' }) },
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
    return Drawer({ task, tasks, workspaceRoot: '/ws', workstreamId: 'ws_a', onClose })
  }
  return { render, updateLocalTask, setTaskParent, setActiveTab, onClose, escapeCalls }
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
})
