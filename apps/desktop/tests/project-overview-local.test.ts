import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as projectViews from '../src/shared/project-views'
import * as projectWorkspace from '../src/shared/project-workspace'
import * as repoDisplay from '../src/shared/repo-display'

const componentPath = resolve(__dirname, '../src/renderer/src/components/ProjectOverview.tsx')

interface RenderNode {
  type?: unknown
  props?: Record<string, unknown> & { children?: unknown }
}

function findNodes(node: unknown, predicate: (node: RenderNode) => boolean, out: RenderNode[] = []): RenderNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const current = node as RenderNode
  if (predicate(current)) out.push(current)
  if (current.props && 'children' in current.props) findNodes(current.props.children, predicate, out)
  return out
}

function textContent(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textContent((node as RenderNode).props?.children)
  }
  return ''
}

function renderOverview(
  repos: unknown[],
  options: {
    workspace?: Record<string, unknown>
    workstream?: Record<string, unknown>
    workspaceModule?: typeof projectWorkspace
    runEffects?: boolean
  } = {}
) {
  const hooks: unknown[] = []
  let cursor = 0
  const state = {
    snapshot: {
      accounts: [{
        login: 'alice',
        nodeId: '1',
        avatarUrl: 'https://example.test/a.png',
        source: 'gh',
        enabled: true
      }],
      settings: { preferredAgentCli: 'codex', resolvedTheme: 'light' }
    },
    localRevision: 0,
    selectedWorkspaceRoot: '/workspace',
    setWorkstreamIdentity: vi.fn(async () => {}),
    selectWorkspace: vi.fn()
  }
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        return [hooks[index], (next: unknown) => { hooks[index] = next }]
      },
      useEffect: (effect: () => void | (() => void)) => {
        if (options.runEffects) effect()
      },
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': {
      Bot: 'Bot',
      ExternalLink: 'ExternalLink',
      FolderGit2: 'FolderGit2',
      Terminal: 'Terminal'
    },
    '../../../shared/project-views': projectViews,
    '../../../shared/project-workspace': options.workspaceModule ?? projectWorkspace,
    '../../../shared/repo-display': repoDisplay,
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../store/useRailStore': {
      useRailStore: Object.assign(() => state, { getState: () => state })
    },
    './AccountRepoLabel': { AccountRepoLabel: 'AccountRepoLabel' },
    './LocalMilestonesCard': { LocalMilestonesCard: 'LocalMilestonesCard' },
    './ProjectIcon': {
      IconPicker: 'IconPicker',
      WorkstreamLineIcon: 'WorkstreamLineIcon',
      WorkspaceBadgeIcon: 'WorkspaceBadgeIcon'
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: { innerWidth: 1200, innerHeight: 800, rail: { openExternal: vi.fn() } }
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
  const Overview = (sandbox.exports as {
    ProjectOverview: (input: Record<string, unknown>) => unknown
  }).ProjectOverview
  const workstream = {
    id: 'ws_default',
    name: 'Overview Workstream',
    description: 'Local workstream description',
    icon: 'project',
    color: 'forest',
    host: null,
    active: true,
    totalTasks: 0,
    completedTasks: 0,
    incompleteTasks: 0,
    runningWorkers: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...options.workstream
  }
  const tree = Overview({
    workspace: {
      root: '/workspace',
      name: 'Workspace',
      icon: 'terminal',
      color: 'forest',
      repos,
      workstreams: [workstream],
      ...options.workspace
    },
    workstream
  })
  return { tree, state }
}

describe('ProjectOverview local refactor', () => {
  it('renders metadata repo accounts and the full local milestones block without a properties link', () => {
    const { tree } = renderOverview([
      { id: 'remote', name: 'remote', github: { owner: 'alice', repo: 'remote', accountLogin: 'alice' } },
      { id: 'local', name: 'legacy-local', path: 'legacy-local' }
    ])
    const text = textContent(tree)
    expect(text).toContain('Overview Workstream')
    expect(text).toContain('Local workstream description')
    expect(text).toContain('legacy-local')
    expect(text).toContain('overview.hostLabel')
    expect(text).toContain('overview.workerLabel')

    const repoLabels = findNodes(tree, (node) => node.type === 'AccountRepoLabel')
    expect(repoLabels).toHaveLength(1)
    expect(repoLabels[0].props).toMatchObject({ login: 'alice', repoName: 'remote' })

    const milestoneBlocks = findNodes(tree, (node) => node.type === 'LocalMilestonesCard')
    expect(milestoneBlocks).toHaveLength(1)
    expect(milestoneBlocks[0].props).toMatchObject({
      workspaceRoot: '/workspace',
      workstreamId: 'ws_default',
      variant: 'full'
    })

    const propertyButtons = findNodes(tree, (node) => {
      if (node.type !== 'button') return false
      const label = textContent(node.props?.children)
      return label.includes('properties.title') || label.includes('→')
    })
    expect(propertyButtons).toHaveLength(0)
  })

  it('shows a local-only badge when there are no linked repositories', () => {
    const { tree } = renderOverview([])
    expect(textContent(tree)).toContain('overview.onlyLocal')
    expect(findNodes(tree, (node) => node.type === 'AccountRepoLabel')).toHaveLength(0)
  })

  it('shows an empty state and skips loading when the workstream is not visible', () => {
    const subscribeSharedProjectData = vi.fn()
    const workspaceModule = {
      ...projectWorkspace,
      subscribeSharedProjectData
    } as unknown as typeof projectWorkspace
    const { tree } = renderOverview([], {
      workspace: { workstreams: [] },
      workstream: { id: 'ws_hidden' },
      workspaceModule,
      runEffects: true
    })
    expect(textContent(tree)).toContain('workspace.noWorkstream')
    expect(findNodes(tree, (node) => node.type === 'LocalMilestonesCard')).toHaveLength(0)
    expect(subscribeSharedProjectData).not.toHaveBeenCalled()
  })
})
