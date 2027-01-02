import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as escapeStack from '../src/shared/escape-stack'
import * as localMilestones from '../src/shared/local-milestones'
import type { LocalTaskRow } from '../src/shared/types'

const componentPath = resolve(__dirname, '../src/renderer/src/components/LocalMilestonesCard.tsx')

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

function findAll(node: unknown, predicate: (node: RenderNode) => boolean, out: RenderNode[] = []): RenderNode[] {
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, predicate, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const current = node as RenderNode
  if (predicate(current)) out.push(current)
  findAll(current.props?.children, predicate, out)
  return out
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!node || typeof node !== 'object') return ''
  return textOf((node as RenderNode).props?.children)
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

interface CardProps {
  tasks: LocalTaskRow[]
  workspaceRoot: string
  workstreamId?: string
  variant?: 'full' | 'preview'
  disabled?: boolean
}

function setup(initialProps: CardProps) {
  const createLocalMilestone = vi.fn(async () => makeTask({ id: 'NEW-M', title: 'New milestone' }))
  const createLocalTask = vi.fn(async () => makeTask({ id: 'NEW-T', title: 'New task' }))
  const setTaskParent = vi.fn(async () => makeTask({ id: 'TASK-1', title: 'Task' }))
  let props = initialProps
  const hooks: unknown[] = []
  const effectDeps: Record<number, unknown[] | undefined> = {}
  const pendingEffects: Array<() => void> = []
  let cursor = 0
  const jsx = (type: unknown, jsxProps: Record<string, unknown>) => ({ type, props: jsxProps })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) {
          hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        }
        return [
          hooks[index],
          (next: unknown) => {
            hooks[index] = typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(hooks[index])
              : next
          }
        ]
      },
      useEffect: (effect: () => void, deps?: unknown[]) => {
        const index = cursor++
        const previous = effectDeps[index]
        const changed =
          previous === undefined ||
          deps === undefined ||
          deps.length !== previous.length ||
          deps.some((value, i) => !Object.is(value, previous[i]))
        if (changed) {
          effectDeps[index] = deps ? [...deps] : undefined
          pendingEffects.push(effect)
        }
      },
      useMemo: (factory: () => unknown) => {
        cursor++
        return factory()
      },
      useRef: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = { current: initial }
        return hooks[index]
      }
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': {
      ChevronDown: 'ChevronDown',
      ChevronUp: 'ChevronUp',
      Link2: 'Link2',
      Plus: 'Plus',
      Unlink: 'Unlink'
    },
    '../../../shared/project-views': {},
    '../../../shared/local-milestones': localMilestones,
    '../../../shared/escape-stack': escapeStack,
    '../hooks/useEscapeLayer': { useEscapeLayer: () => {} },
    '../i18n': { useI18n: () => ({ t: (key: string) => key, resolvedLanguage: 'en-US' }) },
    '../store/useRailStore': {
      useRailStore: () => ({ createLocalMilestone, createLocalTask, setTaskParent })
    },
    './CreateMilestoneModal': { CreateMilestoneModal: 'CreateMilestoneModal' },
    './StatusIcons': {
      MiniProgressRing: 'MiniProgressRing',
      ProgressRingPill: 'ProgressRingPill',
      StatusIcon: 'StatusIcon'
    },
    './TaskDetailDrawer': { TaskDetailDrawer: 'TaskDetailDrawer' }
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
  const Card = (sandbox.exports as {
    LocalMilestonesCard: (input: Record<string, unknown>) => unknown
  }).LocalMilestonesCard
  const render = (nextProps?: Partial<CardProps>) => {
    if (nextProps) props = { ...props, ...nextProps }
    cursor = 0
    let tree = Card(props as unknown as Record<string, unknown>)
    let guard = 0
    while (pendingEffects.length && guard++ < 5) {
      const batch = pendingEffects.splice(0)
      for (const effect of batch) effect()
      cursor = 0
      tree = Card(props as unknown as Record<string, unknown>)
    }
    return tree
  }
  return { render, createLocalMilestone, createLocalTask, setTaskParent }
}

function expandMilestone(tree: unknown): void {
  const expand = findNode(tree, (node) => node.props?.['aria-label'] === 'milestones.expand')!
  ;(expand.props?.onClick as () => void)()
}

function openAttach(tree: unknown): void {
  const attach = findNode(
    tree,
    (node) => node.type === 'button' && textOf(node).includes('milestones.attachExisting')
  )!
  ;(attach.props?.onClick as () => void)()
}

describe('LocalMilestonesCard', () => {
  it('lists all unassigned candidates and filters them by keyword', () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const candidates = Array.from({ length: 15 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0')
      return makeTask({ id: `CAND-${number}`, title: `Candidate ${number}` })
    })
    const { render } = setup({
      tasks: [milestone, ...candidates],
      workspaceRoot: '/ws',
      workstreamId: 'ws_a'
    })
    let tree = render()
    expandMilestone(tree)
    tree = render()
    openAttach(tree)
    tree = render()

    const visibleCandidates = () =>
      findAll(tree, (node) => node.type === 'button' && /^Candidate \d+$/.test(textOf(node).trim()))
    expect(visibleCandidates()).toHaveLength(15)

    const search = findNode(
      tree,
      (node) => node.props?.['aria-label'] === 'milestones.attachSearchPlaceholder'
    )!
    ;(search.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Candidate 15' }
    })
    tree = render()
    const filtered = findAll(
      tree,
      (node) => node.type === 'button' && /^Candidate \d+$/.test(textOf(node).trim())
    )
    expect(filtered).toHaveLength(1)
    expect(textOf(filtered[0])).toBe('Candidate 15')
    const filteredInput = findNode(
      tree,
      (node) => node.props?.['aria-label'] === 'milestones.attachSearchPlaceholder'
    )!
    expect(filteredInput.props?.value).toBe('Candidate 15')

    ;(filteredInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'not-a-task' }
    })
    tree = render()
    expect(
      findAll(tree, (node) => node.type === 'button' && /^Candidate \d+$/.test(textOf(node).trim()))
    ).toHaveLength(0)
    expect(textOf(tree)).toContain('milestones.attachNoMatch')
  })

  it('disables writes when disabled or when no visible workstream is provided', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const child = makeTask({ id: 'C1', title: 'Child', parentTaskId: 'M1' })
    const variants: Array<Partial<CardProps>> = [
      { workspaceRoot: '/ws', workstreamId: 'ws_a', disabled: true },
      { workspaceRoot: '/ws', workstreamId: undefined, disabled: false }
    ]
    for (const variant of variants) {
      const { render, createLocalMilestone, createLocalTask, setTaskParent } = setup({
        tasks: [milestone, child],
        workspaceRoot: '/ws',
        workstreamId: 'ws_a',
        ...variant
      })
      let tree = render()
      const createButton = findNode(
        tree,
        (node) => node.type === 'button' && textOf(node).includes('milestones.create')
      )!
      expect(createButton.props?.disabled).toBe(true)
      const modal = findNode(tree, (node) => node.type === 'CreateMilestoneModal')!
      expect(modal.props?.open).toBe(false)
      await (modal.props?.onCreate as (input: { title: string }) => Promise<void>)({
        title: 'Blocked'
      })
      expect(createLocalMilestone).not.toHaveBeenCalled()

      expandMilestone(tree)
      tree = render()
      const unbind = findNode(tree, (node) => node.props?.['aria-label'] === 'milestones.unbind')!
      expect(unbind.props?.disabled).toBe(true)
      ;(unbind.props?.onClick as () => void)()
      expect(setTaskParent).not.toHaveBeenCalled()
      const draft = findNode(
        tree,
        (node) => node.props?.['aria-label'] === 'milestones.addChildPlaceholder'
      )!
      expect(draft.props?.disabled).toBe(true)
      ;(draft.props?.onChange as (event: { target: { value: string } }) => void)({
        target: { value: 'Should not save' }
      })
      tree = render()
      const form = findNode(tree, (node) => node.type === 'form')!
      ;(form.props?.onSubmit as (event: { preventDefault: () => void }) => void)({
        preventDefault: () => {}
      })
      await Promise.resolve()
      expect(createLocalTask).not.toHaveBeenCalled()
      const attach = findNode(
        tree,
        (node) => node.type === 'button' && textOf(node).includes('milestones.attachExisting')
      )!
      expect(attach.props?.disabled).toBe(true)
    }
  })

  it('resets draft, expansion, attach menu and drawer when the workstream scope changes', async () => {
    const milestone = makeTask({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const child = makeTask({ id: 'C1', title: 'Child', parentTaskId: 'M1' })
    const { render, createLocalTask } = setup({
      tasks: [milestone, child],
      workspaceRoot: '/ws',
      workstreamId: 'ws_a'
    })
    let releaseCreate: ((task: LocalTaskRow) => void) | null = null
    createLocalTask.mockImplementation(
      () =>
        new Promise<LocalTaskRow>((resolve) => {
          releaseCreate = resolve
        })
    )
    let tree = render()
    expandMilestone(tree)
    tree = render()
    const draft = findNode(
      tree,
      (node) => node.props?.['aria-label'] === 'milestones.addChildPlaceholder'
    )!
    ;(draft.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Draft child' }
    })
    tree = render()
    openAttach(tree)
    tree = render()
    const search = findNode(
      tree,
      (node) => node.props?.['aria-label'] === 'milestones.attachSearchPlaceholder'
    )!
    ;(search.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'query' }
    })
    tree = render()
    const milestoneButton = findNode(
      tree,
      (node) => node.type === 'button' && node.props?.title === 'Milestone'
    )!
    ;(milestoneButton.props?.onClick as () => void)()
    tree = render()
    expect(findNode(tree, (node) => node.type === 'TaskDetailDrawer')?.props?.task).toMatchObject({
      id: 'M1'
    })

    const form = findNode(tree, (node) => node.type === 'form')!
    ;(form.props?.onSubmit as (event: { preventDefault: () => void }) => void)({
      preventDefault: () => {}
    })
    expect(createLocalTask).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      workstreamId: 'ws_a',
      title: 'Draft child',
      parentTaskId: 'M1'
    })

    tree = render({ workstreamId: 'ws_b' })
    expect(findNode(tree, (node) => node.type === 'TaskDetailDrawer')?.props?.task).toBeNull()
    expect(
      findNode(tree, (node) => node.props?.['aria-label'] === 'milestones.attachSearchPlaceholder')
    ).toBeNull()
    const expand = findNode(tree, (node) => node.props?.['aria-label'] === 'milestones.expand')!
    expect(expand.props?.['aria-expanded']).toBe(false)

    releaseCreate!(makeTask({ id: 'NEW-T', title: 'Draft child', parentTaskId: 'M1' }))
    await Promise.resolve()
    await Promise.resolve()
    tree = render()
    const expandAfter = findNode(tree, (node) => node.props?.['aria-label'] === 'milestones.expand')!
    expect(expandAfter.props?.['aria-expanded']).toBe(false)
  })

  it('closes the drawer when the open task is deleted or its id is reused by a new task', () => {
    const milestone = makeTask({
      id: 'M1',
      title: 'Original milestone',
      createdAt: '2026-01-01T00:00:00.000Z',
      fields: { milestone: true }
    })
    const { render } = setup({
      tasks: [milestone],
      workspaceRoot: '/ws',
      workstreamId: 'ws_a'
    })
    let tree = render()
    const milestoneButton = findNode(
      tree,
      (node) => node.type === 'button' && node.props?.title === 'Original milestone'
    )!
    ;(milestoneButton.props?.onClick as () => void)()
    tree = render()
    expect(findNode(tree, (node) => node.type === 'TaskDetailDrawer')?.props?.task).toMatchObject({
      id: 'M1'
    })

    tree = render({ tasks: [] })
    expect(findNode(tree, (node) => node.type === 'TaskDetailDrawer')?.props?.task).toBeNull()

    const reused = makeTask({
      id: 'M1',
      title: 'Reused milestone',
      createdAt: '2026-12-01T00:00:00.000Z',
      fields: { milestone: true }
    })
    tree = render({ tasks: [reused] })
    expect(findNode(tree, (node) => node.type === 'TaskDetailDrawer')?.props?.task).toBeNull()
  })
})
