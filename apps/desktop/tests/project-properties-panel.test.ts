import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as agentDispatch from '../src/shared/agent-dispatch'
import * as localMilestones from '../src/shared/local-milestones'
import * as projectViews from '../src/shared/project-views'
import * as projectWorkspace from '../src/shared/project-workspace'
import * as repoDisplay from '../src/shared/repo-display'
import { translate, type MessageKey } from '../src/renderer/src/i18n/core'

const componentsDir = resolve(__dirname, '../src/renderer/src/components')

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

function renderPanel(
  accounts: unknown[],
  openLocalDirectory = vi.fn(async () => true),
  options: {
    workspace?: Record<string, unknown>
    workstream?: Record<string, unknown>
    workspaceModule?: typeof projectWorkspace
    runEffects?: boolean
    language?: 'zh-CN'
  } = {}
) {
  const hooks: unknown[] = []
  let cursor = 0
  const state = {
    snapshot: {
      accounts,
      settings: { preferredAgentCli: null },
      repos: [],
      repoLocalPaths: {}
    },
    localRevision: 0,
    osUsername: 'tester',
    loadOsIdentity: vi.fn(),
    setActiveTab: vi.fn(),
    setFilters: vi.fn(),
    showToast: vi.fn()
  }
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) { hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial }
        return [hooks[index], (next: unknown) => {
          hooks[index] = typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks[index])
            : next
        }]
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
      FolderOpen: 'FolderOpen',
      Lock: 'Lock',
      MessageSquareText: 'MessageSquareText',
      StickyNote: 'StickyNote'
    },
    '../../../shared/agent-dispatch': agentDispatch,
    '../../../shared/local-milestones': localMilestones,
    '../../../shared/project-views': projectViews,
    '../../../shared/project-workspace': options.workspaceModule ?? projectWorkspace,
    '../../../shared/repo-display': repoDisplay,
    './AccountAvatar': { AccountAvatar: 'AccountAvatar', PlatformIcon: 'PlatformIcon' },
    './AccountRepoLabel': { AccountRepoLabel: 'AccountRepoLabel' },
    './LocalMilestonesCard': { LocalMilestonesCard: 'LocalMilestonesCard' },
    './StatusIcons': {
      formatRelativeTime: (iso: string) => (iso ? 'relative-time' : ''),
      MiniProgressRing: 'MiniProgressRing',
      StatusIcon: 'StatusIcon'
    },
    './TaskDetailDrawer': { TaskDetailDrawer: 'TaskDetailDrawer' },
    '../i18n': {
      useI18n: () => ({
        t: options.language
          ? (key: string) => translate(options.language!, key as MessageKey)
          : (key: string) => key,
        resolvedLanguage: options.language ?? 'zh-CN'
      })
    },
    '../store/useRailStore': { useRailStore: () => state }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: {
      rail: {
        openLocalDirectory,
        openExternal: vi.fn()
      }
    }
  }
  const source = readFileSync(resolve(componentsDir, 'ProjectPropertiesPanel.tsx'), 'utf8')
  vm.runInNewContext(transpile(source), sandbox)
  const Panel = (sandbox.exports as {
    ProjectPropertiesPanel: (input: Record<string, unknown>) => unknown
  }).ProjectPropertiesPanel
  const workstream = {
    id: 'ws_default',
    name: 'Default',
    active: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...options.workstream
  }
  const render = () => {
    cursor = 0
    return Panel({
      workspace: {
        root: '/workspace',
        name: 'Workspace',
        icon: 'terminal',
        color: 'forest',
        updatedAt: '2026-01-01T00:00:00.000Z',
        githubRepos: ['org/remote'],
        repos: [
          { id: 'legacy-local', name: 'legacy-local', path: 'legacy-local' },
          {
            id: 'org-remote',
            name: 'remote',
            github: { owner: 'org', repo: 'remote', accountLogin: 'alice' }
          }
        ],
        workstreams: [workstream],
        ...options.workspace
      },
      workstream
    })
  }
  const tree = render()
  return { tree, render, state, openLocalDirectory }
}

describe('ProjectPropertiesPanel local overview cards', () => {
  it('renders four read-only local cards without repo editing, local directory actions, or task issue linker', async () => {
    const { tree, openLocalDirectory } = renderPanel([])
    const allText = textContent(tree)
    expect(allText).toContain('properties.title')
    expect(allText).toContain('properties.progress')
    expect(allText).toContain('properties.activity')
    expect(allText).toContain('properties.workflowStatus')
    expect(allText).toContain('properties.owner')
    expect(allText).toContain('properties.updatedAt')
    expect(allText).toContain('properties.localMode')

    const buttons = findNodes(tree, (node) => node.type === 'button')
    const labels = buttons.map((button) => textContent(button.props?.children))
    for (const removed of [
      'properties.linkRemoteRepo',
      'properties.addLocalRepo',
      'properties.removeRepo',
      'properties.relocateDir',
      'properties.removeFromList',
      'properties.taskIssues'
    ]) {
      expect(labels.some((label) => label.includes(removed))).toBe(false)
    }
    expect(findNodes(tree, (node) => node.type === 'TaskIssueLinker' || node.type === 'RemoteRepoPicker')).toHaveLength(0)

    const milestoneCards = findNodes(tree, (node) => node.type === 'LocalMilestonesCard')
    expect(milestoneCards).toHaveLength(1)
    expect(milestoneCards[0].props?.variant).toBe('preview')

    const repoLabels = findNodes(tree, (node) => node.type === 'AccountRepoLabel')
    expect(repoLabels).toHaveLength(1)
    expect(repoLabels[0].props).toMatchObject({ login: 'alice', repoName: 'remote' })
    expect(allText).toContain('legacy-local')

    // No GitHub account yet: owner falls back to the local user.
    expect(findNodes(tree, (node) => node.type === 'PlatformIcon')).toHaveLength(1)
    expect(allText).toContain('tester')

    const openButton = buttons.find((button) => String(button.props?.title ?? '').includes('properties.openDir'))
    expect(openButton).toBeTruthy()
    await (openButton!.props?.onClick as () => Promise<void>)()
    expect(openLocalDirectory).toHaveBeenCalledWith('/workspace')
  })

  it('prefers the linked GitHub account avatar for the owner', () => {
    const accounts = [{
      login: 'alice',
      nodeId: '1',
      avatarUrl: 'https://example.test/alice.png',
      source: 'gh',
      enabled: true
    }]
    const { tree } = renderPanel(accounts)
    const avatars = findNodes(tree, (node) => node.type === 'AccountAvatar')
    expect(avatars).toHaveLength(1)
    expect(avatars[0].props).toMatchObject({
      login: 'alice',
      avatarUrl: 'https://example.test/alice.png'
    })
    expect(textContent(tree)).toContain('@alice')
  })

  it('shows local-only state when the workspace has no repositories', () => {
    const hooks: unknown[] = []
    let cursor = 0
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const modules: Record<string, unknown> = {
      react: {
        useState: (initial: unknown) => {
          const index = cursor++
          if (!(index in hooks)) { hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial }
          return [hooks[index], (next: unknown) => { hooks[index] = next }]
        },
        useEffect: () => {},
        useMemo: (factory: () => unknown) => factory()
      },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'lucide-react': {
        Bot: 'Bot',
        ExternalLink: 'ExternalLink',
        FolderGit2: 'FolderGit2',
        FolderOpen: 'FolderOpen',
        Lock: 'Lock',
        MessageSquareText: 'MessageSquareText',
        StickyNote: 'StickyNote'
      },
      '../../../shared/agent-dispatch': agentDispatch,
      '../../../shared/local-milestones': localMilestones,
      '../../../shared/project-views': projectViews,
      '../../../shared/project-workspace': projectWorkspace,
      '../../../shared/repo-display': repoDisplay,
      './AccountAvatar': { AccountAvatar: 'AccountAvatar', PlatformIcon: 'PlatformIcon' },
      './AccountRepoLabel': { AccountRepoLabel: 'AccountRepoLabel' },
      './LocalMilestonesCard': { LocalMilestonesCard: 'LocalMilestonesCard' },
      './StatusIcons': {
        formatRelativeTime: (iso: string) => (iso ? 'relative-time' : ''),
        MiniProgressRing: 'MiniProgressRing',
        StatusIcon: 'StatusIcon'
      },
      './TaskDetailDrawer': { TaskDetailDrawer: 'TaskDetailDrawer' },
      '../i18n': { useI18n: () => ({ t: (key: string) => key, resolvedLanguage: 'zh-CN' }) },
      '../store/useRailStore': {
        useRailStore: () => ({
          snapshot: { accounts: [], settings: { preferredAgentCli: null } },
          localRevision: 0,
          osUsername: 'tester',
          loadOsIdentity: vi.fn(),
          setActiveTab: vi.fn(),
          setFilters: vi.fn(),
          showToast: vi.fn()
        })
      }
    }
    const sandbox: Record<string, unknown> = {
      exports: {},
      require: (name: string) => modules[name],
      window: { rail: { openLocalDirectory: vi.fn(), openExternal: vi.fn() } }
    }
    vm.runInNewContext(
      transpile(readFileSync(resolve(componentsDir, 'ProjectPropertiesPanel.tsx'), 'utf8')),
      sandbox
    )
    const Panel = (sandbox.exports as {
      ProjectPropertiesPanel: (input: Record<string, unknown>) => unknown
    }).ProjectPropertiesPanel
    const workstream = {
      id: 'ws_default',
      name: 'Default',
      active: true,
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
    const tree = Panel({
      workspace: {
        root: '/workspace',
        name: 'Workspace',
        icon: 'terminal',
        color: 'forest',
        repos: [],
        githubRepos: [],
        workstreams: [workstream],
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      workstream
    })
    expect(textContent(tree)).toContain('overview.onlyLocal')
  })

  it('renders priority breakdown rows as read-only stats without a fake task jump', () => {
    const makeLocalTask = (id: string, status: string, priority: string) => ({
      id,
      title: id,
      status,
      priority,
      parentTaskId: null,
      fields: {},
      notes: '',
      stage: null,
      links: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z'
    })
    const local = {
      ...projectWorkspace.emptyLocalProjectData(),
      tasks: [makeLocalTask('T1', 'todo', 'High'), makeLocalTask('T2', 'done', 'Low')]
    }
    const subscribeSharedProjectData = vi.fn((options: { onData: (data: unknown) => void }) => {
      options.onData({ brief: null, local })
      return () => {}
    })
    const workspaceModule = {
      ...projectWorkspace,
      subscribeSharedProjectData
    } as unknown as typeof projectWorkspace
    const { render, state } = renderPanel([], vi.fn(async () => true), {
      workspaceModule,
      runEffects: true
    })
    let tree = render()
    const statusRow = findNodes(tree, (node) => node.type === 'button' && textContent(node).includes('Todo'))
    expect(statusRow.length).toBeGreaterThan(0)
    expect(typeof statusRow[0].props?.onClick).toBe('function')

    const priorityTab = findNodes(
      tree,
      (node) => node.type === 'button' && textContent(node) === 'properties.priority'
    )[0]
    ;(priorityTab.props?.onClick as () => void)()
    tree = render()
    const priorityRowButtons = findNodes(
      tree,
      (node) =>
        node.type === 'button' &&
        ['High', 'Low'].some((label) => textContent(node).includes(label))
    )
    expect(priorityRowButtons).toHaveLength(0)
    const priorityRows = findNodes(
      tree,
      (node) => node.type === 'div' && textContent(node) === 'taskDrawer.priorityHighproperties.pctOfTotal'
    )
    expect(priorityRows.length).toBeGreaterThan(0)
    expect(priorityRows[0].props?.onClick).toBeUndefined()
    expect(state.setFilters).not.toHaveBeenCalled()
    expect(state.setActiveTab).not.toHaveBeenCalled()
  })

  it('renders Chinese progress labels and canceled task activity copy', () => {
    const makeLocalTask = (
      id: string,
      title: string,
      status: string,
      priority: string,
      createdAt: string,
      updatedAt: string
    ) => ({
      id,
      title,
      status,
      priority,
      parentTaskId: null,
      fields: {},
      notes: '',
      stage: null,
      links: [],
      createdAt,
      updatedAt
    })
    const local = {
      ...projectWorkspace.emptyLocalProjectData(),
      tasks: [
        makeLocalTask('T1', '任务一', 'todo', 'High', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
        makeLocalTask('T2', '任务二', 'canceled', 'Medium', '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z')
      ]
    }
    const subscribeSharedProjectData = vi.fn((options: { onData: (data: unknown) => void }) => {
      options.onData({ brief: null, local })
      return () => {}
    })
    const workspaceModule = {
      ...projectWorkspace,
      subscribeSharedProjectData
    } as unknown as typeof projectWorkspace
    const { render } = renderPanel([], vi.fn(async () => true), {
      workspaceModule,
      runEffects: true,
      language: 'zh-CN'
    })
    let tree = render()
    let allText = textContent(tree)
    expect(findNodes(tree, (node) => node.type === 'span' && textContent(node) === '待办')).not.toHaveLength(0)
    expect(findNodes(tree, (node) => node.type === 'span' && textContent(node) === '已取消')).not.toHaveLength(0)
    expect(allText).toContain('取消了任务')
    expect(allText).not.toContain('完成了任务')
    expect(allText).not.toMatch(/\b(?:Todo|Canceled|High|Medium)\b/)

    const priorityTab = findNodes(
      tree,
      (node) => node.type === 'button' && textContent(node) === '优先级'
    )[0]
    ;(priorityTab.props?.onClick as () => void)()
    tree = render()
    allText = textContent(tree)
    expect(findNodes(tree, (node) => node.type === 'span' && textContent(node) === '高')).not.toHaveLength(0)
    expect(findNodes(tree, (node) => node.type === 'span' && textContent(node) === '中')).not.toHaveLength(0)
    expect(allText).toContain('取消了任务')
    expect(allText).not.toMatch(/\b(?:High|Medium)\b/)
  })

  it('shows an empty state and stops loading when no visible workstream remains', () => {
    const subscribeSharedProjectData = vi.fn()
    const workspaceModule = {
      ...projectWorkspace,
      subscribeSharedProjectData
    } as unknown as typeof projectWorkspace
    for (const workstream of [{ id: '' }, { id: 'ws_hidden' }]) {
      const { tree } = renderPanel([], vi.fn(async () => true), {
        workspace: {
          workstreams: workstream.id === 'ws_hidden' ? [{ id: 'ws_visible' }] : []
        },
        workstream,
        workspaceModule,
        runEffects: true
      })
      expect(textContent(tree)).toContain('workspace.noWorkstream')
      expect(findNodes(tree, (node) => node.type === 'LocalMilestonesCard')).toHaveLength(0)
      expect(findNodes(tree, (node) => node.type === 'TaskDetailDrawer')).toHaveLength(0)
    }
    expect(subscribeSharedProjectData).not.toHaveBeenCalled()
  })
})
