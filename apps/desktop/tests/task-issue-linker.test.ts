import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const componentPath = resolve(__dirname, '../src/renderer/src/components/TaskIssueLinker.tsx')

function transpile(source: string): string {
  return transpileModule(source, {
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.CommonJS,
      jsx: JsxEmit.ReactJSX
    }
  }).outputText
}

interface RenderNode {
  type?: unknown
  props?: {
    children?: unknown
    disabled?: boolean
    value?: string
    onClick?: () => void | Promise<void>
    onChange?: (event: { target: { value: string } }) => void
    [key: string]: unknown
  }
}

function flatten(node: unknown): RenderNode[] {
  if (Array.isArray(node)) return node.flatMap(flatten)
  if (!node || typeof node !== 'object') return []
  const current = node as RenderNode
  return [current, ...flatten(current.props?.children)]
}

function textOf(node: RenderNode): string {
  const children = node.props?.children
  if (typeof children === 'string') return children
  if (Array.isArray(children)) return children.map((child) =>
    typeof child === 'string' ? child : child && typeof child === 'object' ? textOf(child as RenderNode) : ''
  ).join('')
  return ''
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('TaskIssueLinker desktop UI', () => {
  it('loads local tasks, looks up by reference, links, and unlinks through the desktop IPC API', async () => {
    const baseTask = {
      id: 'TASK-1',
      title: 'Current local task',
      status: 'todo',
      updatedAt: '2026-01-01T00:00:00.000Z',
      githubIssue: null
    }
    const issue = {
      owner: 'alice',
      repo: 'rail',
      number: 12,
      url: 'https://github.com/alice/rail/issues/12',
      title: 'Fix issue link',
      state: 'open' as const
    }
    const linkedTask = {
      ...baseTask,
      githubIssue: {
        owner: issue.owner,
        repo: issue.repo,
        number: issue.number,
        url: issue.url
      }
    }
    const listTaskIssues = vi.fn(async () => [baseTask])
    const lookupTaskIssue = vi.fn(async () => issue)
    const linkTaskIssue = vi.fn(async () => ({ task: linkedTask, issue }))
    const unlinkTaskIssue = vi.fn(async () => ({ task: baseTask }))
    const openExternal = vi.fn(async () => {})
    const bumpLocalRevision = vi.fn()
    const storeState = { localRevision: 0, bumpLocalRevision }

    const hooks: unknown[] = []
    const pendingEffects: Array<() => void> = []
    let cursor = 0
    const useState = (initial: unknown) => {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hooks[index], (next: unknown) => {
        hooks[index] = typeof next === 'function'
          ? (next as (previous: unknown) => unknown)(hooks[index])
          : next
      }]
    }
    const useEffect = (effect: () => void | (() => void), deps?: unknown[]) => {
      const index = cursor++
      const previous = hooks[index] as unknown[] | undefined
      const changed = !previous || !deps || deps.some((dep, i) => dep !== previous[i])
      hooks[index] = deps
      if (changed) pendingEffects.push(effect)
    }
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const useRailStore = (selector: (state: typeof storeState) => unknown) => selector(storeState)
    const modules: Record<string, unknown> = {
      react: { useState, useEffect },
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
      'lucide-react': {
        ExternalLink: 'ExternalLink',
        GitPullRequest: 'GitPullRequest',
        Link2: 'Link2',
        Search: 'Search',
        Unlink: 'Unlink'
      },
      '../i18n': {
        useI18n: () => ({
          t: (key: string, vars?: Record<string, unknown>) =>
            vars ? `${key}:${Object.values(vars).join(' ')}` : key
        })
      },
      '../store/useRailStore': { useRailStore }
    }
    const sandbox: Record<string, unknown> = {
      exports: {},
      require: (name: string) => modules[name],
      window: {
        rail: {
          listTaskIssues,
          lookupTaskIssue,
          linkTaskIssue,
          unlinkTaskIssue,
          openExternal
        }
      }
    }
    vm.runInNewContext(transpile(readFileSync(componentPath, 'utf8')), sandbox)
    const TaskIssueLinker = (sandbox.exports as {
      TaskIssueLinker: (props: { workspace: { root: string }; workstreamId: string }) => RenderNode
    }).TaskIssueLinker
    const render = async (): Promise<RenderNode> => {
      for (let pass = 0; pass < 6; pass++) {
        cursor = 0
        pendingEffects.length = 0
        const tree = TaskIssueLinker({ workspace: { root: '/repo/a' }, workstreamId: 'ws_one' })
        if (pendingEffects.length === 0) return tree
        for (const effect of pendingEffects) effect()
        await flush()
      }
      cursor = 0
      return TaskIssueLinker({ workspace: { root: '/repo/a' }, workstreamId: 'ws_one' })
    }

    let tree = await render()
    expect(listTaskIssues).toHaveBeenCalledWith({
      workspaceRoot: '/repo/a',
      workstreamId: 'ws_one'
    })
    const input = flatten(tree).find((node) => node.type === 'input')!
    expect(input).toBeDefined()
    input.props!.onChange!({ target: { value: 'https://github.com/alice/rail/issues/12' } })
    tree = await render()

    const lookupButton = flatten(tree).find((node) =>
      node.type === 'button' && textOf(node).includes('properties.taskIssueLookup')
    )!
    expect(lookupButton).toBeDefined()
    await lookupButton.props!.onClick!()
    await flush()
    tree = await render()
    expect(lookupTaskIssue).toHaveBeenCalledWith({
      workspaceRoot: '/repo/a',
      workstreamId: 'ws_one',
      reference: 'https://github.com/alice/rail/issues/12'
    })
    expect(flatten(tree).some((node) => typeof node.props?.children === 'string' &&
      node.props.children.includes('Fix issue link'))).toBe(true)

    const linkButton = flatten(tree).find((node) =>
      node.type === 'button' && textOf(node).includes('properties.taskIssueLink')
    )!
    await linkButton.props!.onClick!()
    await flush()
    tree = await render()
    expect(linkTaskIssue).toHaveBeenCalledWith({
      workspaceRoot: '/repo/a',
      workstreamId: 'ws_one',
      taskId: 'TASK-1',
      reference: 'https://github.com/alice/rail/issues/12'
    })
    expect(bumpLocalRevision).toHaveBeenCalledTimes(1)

    const unlinkButton = flatten(tree).find((node) =>
      node.type === 'button' && node.props?.['aria-label'] === 'properties.taskIssueUnlink'
    )!
    expect(unlinkButton).toBeDefined()
    await unlinkButton.props!.onClick!()
    await flush()
    tree = await render()
    expect(tree).toBeDefined()
    expect(unlinkTaskIssue).toHaveBeenCalledWith({
      workspaceRoot: '/repo/a',
      workstreamId: 'ws_one',
      taskId: 'TASK-1'
    })
  })
})
