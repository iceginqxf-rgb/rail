import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as helpers from '../src/shared/helpers'
import * as workspaceModel from '../src/shared/workspace-model'
import type { RailPullRequest, RailWorkspace } from '../src/shared/types'

const rendererDir = resolve(__dirname, '../src/renderer/src')

function transpile(source: string): string {
  return transpileModule(source, {
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.CommonJS,
      jsx: JsxEmit.ReactJSX
    }
  }).outputText
}

function pullRequest(accountLogin: string, title: string): RailPullRequest {
  return {
    id: 'PR_shared',
    accountLogin,
    repoNameWithOwner: 'org/shared',
    number: 7,
    title,
    body: '',
    url: 'https://github.com/org/shared/pull/7',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefName: 'feature',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: null,
    checksState: null,
    authorLogin: 'dev',
    authorAvatarUrl: '',
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
    mergedAt: null,
    closingIssues: [],
    agentSessions: []
  }
}

function workspaceWithAccount(accountLogin?: string): RailWorkspace {
  return {
    root: '/workspace',
    name: 'Workspace',
    icon: 'terminal',
    color: '',
    repos: [{
      id: 'org-shared',
      name: 'shared',
      path: '.',
      github: {
        owner: 'org',
        repo: 'shared',
        ...(accountLogin ? { accountLogin } : {})
      }
    }],
    githubRepos: ['org/shared'],
    workstreams: [],
    activeWorkstreamId: null,
    missing: false,
    legacy: false,
    initialized: true,
    updatedAt: '2027-01-01T00:00:00Z'
  }
}

interface RenderNode {
  type?: unknown
  props?: Record<string, unknown> & { children?: unknown }
}

function collectStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') {
    out.push(node)
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectStrings(child, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const current = node as RenderNode
  if (current.props && 'children' in current.props) collectStrings(current.props.children, out)
  return out
}

function renderPullRequestList(options: {
  workspace: RailWorkspace
  workspaces?: RailWorkspace[]
  pullRequests: RailPullRequest[]
  accounts?: Array<{ login: string; enabled: boolean }>
}): unknown {
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const state = {
    snapshot: {
      ...(options.accounts ? { accounts: options.accounts } : {}),
      pullRequests: options.pullRequests,
      syncStatus: { syncing: false }
    },
    workspaces: options.workspaces ?? [options.workspace],
    selectedWorkspaceRoot: options.workspace.root,
    prRepoFilter: null,
    setPrRepoFilter: vi.fn(),
    syncPullRequests: vi.fn(async () => ({ status: 'refreshed' })),
    mergePrFromList: vi.fn(async () => {}),
    markPrReadyFromList: vi.fn(async () => {})
  }
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => [initial, vi.fn()],
      useMemo: (factory: () => unknown) => factory(),
      useRef: (initial: unknown) => ({ current: initial }),
      useEffect: () => {}
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'lucide-react': new Proxy({}, { get: (_target, key) => String(key) }),
    '../../../shared/helpers': helpers,
    '../../../shared/escape-stack': { ESCAPE_PRIORITY: { menu: 40 } },
    '../../../shared/workspace-model': workspaceModel,
    '../hooks/useEscapeLayer': { useEscapeLayer: () => {} },
    '../i18n': {
      useI18n: () => ({ t: (key: string) => key }),
      describeActionError: (error: unknown) => String(error)
    },
    '../store/useRailStore': { useRailStore: () => state },
    './MarkdownContent': { MarkdownContent: 'MarkdownContent' }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: {
      confirm: () => true,
      openExternal: vi.fn(),
      setTimeout: () => 1
    }
  }
  vm.runInNewContext(
    transpile(readFileSync(resolve(rendererDir, 'components/PullRequestListView.tsx'), 'utf8')),
    sandbox,
    { filename: 'PullRequestListView.tsx' }
  )
  const PullRequestListView = (sandbox.exports as {
    PullRequestListView: (input: {
      mode: 'workspace'
      workspace: RailWorkspace
    }) => unknown
  }).PullRequestListView
  return PullRequestListView({ mode: 'workspace', workspace: options.workspace })
}

function loadStore() {
  let state: Record<string, unknown>
  const set = (partial: unknown): void => {
    const patch = typeof partial === 'function'
      ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
      : partial as Record<string, unknown>
    state = { ...state, ...patch }
  }
  const get = (): Record<string, unknown> => state
  const create = (initializer: (setter: typeof set, getter: typeof get) => Record<string, unknown>) => {
    state = initializer(set, get)
    const hook = (selector?: (value: Record<string, unknown>) => unknown) =>
      selector ? selector(state) : state
    ;(hook as unknown as { getState: () => Record<string, unknown>; setState: typeof set }).getState = get
    ;(hook as unknown as { getState: () => Record<string, unknown>; setState: typeof set }).setState = set
    return hook
  }
  const snapshotFromState = (): Record<string, unknown> => ({
    ...((state.snapshot as Record<string, unknown> | undefined) ?? {}),
    pullRequests: []
  })
  const mergePullRequest = vi.fn(async () => ({ snapshot: snapshotFromState() }))
  const markPullRequestReady = vi.fn(async () => ({ snapshot: snapshotFromState() }))
  const windowStub = {
    rail: { mergePullRequest, markPullRequestReady }
  }
  const modules: Record<string, unknown> = {
    zustand: { create },
    '../../../shared/host-plugins': { canSyncHostPlugin: () => true },
    '../../../shared/workspace-model': workspaceModel,
    '../i18n/core': {
      loadLanguagePreference: () => 'en',
      resolveLanguage: () => 'en',
      resolveUserErrorMessageKey: (message: string) => message,
      saveLanguagePreference: () => {},
      translate: (_language: string, key: string) => key
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: windowStub
  }
  vm.runInNewContext(
    transpile(readFileSync(resolve(rendererDir, 'store/useRailStore.ts'), 'utf8')),
    sandbox,
    { filename: 'useRailStore.ts' }
  )
  const store = (sandbox.exports as {
    useRailStore: {
      getState: () => Record<string, unknown>
      setState: (partial: unknown) => void
    }
  }).useRailStore
  return { store, mergePullRequest, markPullRequestReady, windowStub }
}

describe('PR display and write scoping by workspace-linked account', () => {
  it('shows only the linked account rows and falls back to repo matching without a binding', () => {
    const rows = [pullRequest('alice', 'Alice PR'), pullRequest('bob', 'Bob PR')]
    const boundText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount('alice'),
      pullRequests: rows
    }))
    expect(boundText).toContain('Alice PR')
    expect(boundText).not.toContain('Bob PR')

    const fallbackText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount(),
      pullRequests: rows
    }))
    expect(fallbackText).toContain('Alice PR')
    expect(fallbackText).toContain('Bob PR')
  })

  it('ignores a disabled or removed workspace binding and shows enabled account rows', () => {
    const rows = [pullRequest('alice', 'Alice PR'), pullRequest('bob', 'Bob PR')]
    const disabledText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount('alice'),
      pullRequests: rows,
      accounts: [{ login: 'alice', enabled: false }, { login: 'bob', enabled: true }]
    }))
    expect(disabledText).toContain('Bob PR')
    expect(disabledText).not.toContain('Alice PR')

    const removedText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount('alice'),
      pullRequests: rows,
      accounts: [{ login: 'bob', enabled: true }]
    }))
    expect(removedText).toContain('Bob PR')
    expect(removedText).not.toContain('Alice PR')
  })

  it('shows fallback account rows when the linked account failed and writes with the PR owner', async () => {
    const accounts = [
      { login: 'alice', enabled: true },
      { login: 'bob', enabled: true }
    ]
    const fallbackText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount('alice'),
      pullRequests: [pullRequest('bob', 'Bob PR')],
      accounts
    }))
    expect(fallbackText).toContain('Bob PR')
    expect(fallbackText).not.toContain('Alice PR')

    const boundText = collectStrings(renderPullRequestList({
      workspace: workspaceWithAccount('alice'),
      pullRequests: [pullRequest('alice', 'Alice PR'), pullRequest('bob', 'Bob PR')],
      accounts
    }))
    expect(boundText).toContain('Alice PR')
    expect(boundText).not.toContain('Bob PR')

    const { store, mergePullRequest, markPullRequestReady } = loadStore()
    store.setState({
      workspaces: [workspaceWithAccount('alice')],
      selectedWorkspaceRoot: '/workspace',
      snapshot: {
        accounts,
        repos: [],
        pullRequests: [pullRequest('bob', 'Bob PR')]
      },
      language: 'en'
    })
    const actions = store.getState() as {
      mergePrFromList: (pr: unknown, method: string) => Promise<void>
      markPrReadyFromList: (pr: unknown) => Promise<void>
    }
    await actions.mergePrFromList({
      id: 'PR_shared',
      accountLogin: 'bob',
      repoNameWithOwner: 'org/shared',
      headRefOid: 'a'.repeat(40)
    }, 'SQUASH')
    expect(mergePullRequest).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared',
      mergeMethod: 'SQUASH',
      expectedHeadOid: 'a'.repeat(40)
    })
    await actions.markPrReadyFromList({
      id: 'PR_shared',
      accountLogin: 'bob',
      repoNameWithOwner: 'org/shared'
    })
    expect(markPullRequestReady).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared'
    })
  })

  it('prefers the current workspace account for merge and ready actions and falls back when unbound', async () => {
    const { store, mergePullRequest, markPullRequestReady } = loadStore()
    store.setState({
      workspaces: [workspaceWithAccount('bob')],
      selectedWorkspaceRoot: '/workspace',
      snapshot: { pullRequests: [pullRequest('alice', 'Alice PR'), pullRequest('bob', 'Bob PR')] },
      language: 'en'
    })
    const actions = store.getState() as {
      mergePrFromList: (pr: unknown, method: string) => Promise<void>
      markPrReadyFromList: (pr: unknown) => Promise<void>
    }
    await actions.mergePrFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      headRefOid: 'a'.repeat(40)
    }, 'SQUASH')
    expect(mergePullRequest).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared',
      mergeMethod: 'SQUASH',
      expectedHeadOid: 'a'.repeat(40)
    })
    await actions.markPrReadyFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared'
    })
    expect(markPullRequestReady).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared'
    })

    store.setState({
      workspaces: [workspaceWithAccount()],
      selectedWorkspaceRoot: '/workspace'
    })
    await actions.mergePrFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      headRefOid: 'a'.repeat(40)
    }, 'MERGE')
    expect(mergePullRequest).toHaveBeenLastCalledWith({
      accountLogin: 'alice',
      pullRequestId: 'PR_shared',
      mergeMethod: 'MERGE',
      expectedHeadOid: 'a'.repeat(40)
    })
  })

  it('falls back to an enabled account when the workspace binding is disabled or removed', async () => {
    const { store, mergePullRequest, markPullRequestReady } = loadStore()
    const actions = store.getState() as {
      mergePrFromList: (pr: unknown, method: string) => Promise<void>
      markPrReadyFromList: (pr: unknown) => Promise<void>
    }
    store.setState({
      workspaces: [workspaceWithAccount('alice')],
      selectedWorkspaceRoot: '/workspace',
      snapshot: {
        accounts: [
          { login: 'alice', enabled: false },
          { login: 'bob', enabled: true }
        ],
        repos: [],
        pullRequests: [pullRequest('alice', 'Alice PR'), pullRequest('bob', 'Bob PR')]
      },
      language: 'en'
    })
    await actions.mergePrFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      headRefOid: 'a'.repeat(40)
    }, 'SQUASH')
    expect(mergePullRequest).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared',
      mergeMethod: 'SQUASH',
      expectedHeadOid: 'a'.repeat(40)
    })
    await actions.markPrReadyFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared'
    })
    expect(markPullRequestReady).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared'
    })

    store.setState({
      snapshot: {
        accounts: [{ login: 'bob', enabled: true }],
        repos: [{ id: 'R_shared', accountLogin: 'bob', nameWithOwner: 'org/shared', isPrivate: false }],
        pullRequests: [pullRequest('alice', 'Alice PR')]
      }
    })
    await actions.mergePrFromList({
      id: 'PR_shared',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      headRefOid: 'a'.repeat(40)
    }, 'MERGE')
    expect(mergePullRequest).toHaveBeenLastCalledWith({
      accountLogin: 'bob',
      pullRequestId: 'PR_shared',
      mergeMethod: 'MERGE',
      expectedHeadOid: 'a'.repeat(40)
    })
  })
})
