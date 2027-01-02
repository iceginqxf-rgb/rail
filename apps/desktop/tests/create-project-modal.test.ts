import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as remoteRepos from '../src/shared/remote-repos'
import * as workspaceModel from '../src/shared/workspace-model'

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
  if (current.props && 'children' in current.props) {
    findNodes(current.props.children, predicate, out)
  }
  return out
}

describe('CreateProjectModal multi-workstream adoption', () => {
  it('adopts multiple checked workstreams without an extra local repository picker', async () => {
    const showToast = vi.fn()
    const createWorkspaceOneStep = vi.fn(async () => ({
      workspace: { root: '/workspace' },
      workstream: { id: 'ws_1' },
      workspaces: []
    }))
    const addWorkspaceRepo = vi.fn(async () => {})
    const state = {
      snapshot: { accounts: [], repos: [], repoLocalPaths: {} },
      createProjectOpen: true,
      createProjectInitialRoot: null,
      setCreateProjectOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      createWorkspaceOneStep,
      addWorkspaceRepo,
      refreshAccountRepos: vi.fn(),
      showToast
    }
    const inspection = {
      root: '/workspace',
      name: 'workspace',
      repos: [{
        id: 'repo-1',
        name: 'repo',
        path: '.',
        github: { owner: 'acme', repo: 'repo' }
      }],
      repoCount: 1,
      repoDetection: 'single' as const,
      initialized: true,
      legacy: false,
      existingWorkstreams: [
        { id: 'ws_1', name: 'One', alreadyShown: false, active: false },
        { id: 'ws_2', name: 'Two', alreadyShown: false, active: false }
      ],
      suggestedWorkstreamName: 'workspace',
      isShown: false
    }
    const initialHookValues: unknown[] = [
      '/workspace',
      inspection,
      false,
      null,
      ['repo-1'],
      [],
      true,
      [],
      'Fresh workstream',
      '',
      false,
      null
    ]
    const hooks: unknown[] = []
    let cursor = 0
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const modules: Record<string, unknown> = {
      react: {
        useState: (initial: unknown) => {
          const index = cursor++
          if (!(index in hooks)) hooks[index] = initialHookValues[index] ?? initial
          return [hooks[index], (next: unknown) => {
            hooks[index] = typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(hooks[index])
              : next
          }]
        },
        useEffect: () => {},
        useMemo: (factory: () => unknown) => factory(),
        useRef: (initial: unknown) => ({ current: initial })
      },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'lucide-react': {
        ChevronDown: 'ChevronDown',
        ChevronRight: 'ChevronRight',
        FolderOpen: 'FolderOpen',
        Plus: 'Plus',
        X: 'X'
      },
      '../../../shared/workspace-model': workspaceModel,
      '../../../shared/remote-repos': remoteRepos,
      '../hooks/useEscapeLayer': { useEscapeLayer: () => {} },
      './RemoteRepoPicker': { RemoteRepoPicker: 'RemoteRepoPicker' },
      '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
      '../store/useRailStore': { useRailStore: () => state }
    }
    const sandbox: Record<string, unknown> = {
      exports: {},
      require: (name: string) => modules[name],
      window: {
        rail: {
          workspaces: { inspect: vi.fn() },
          pickLocalDirectory: vi.fn()
        }
      }
    }
    const source = readFileSync(resolve(componentsDir, 'CreateProjectModal.tsx'), 'utf8')
    vm.runInNewContext(transpile(source), sandbox)
    const CreateProjectModal = (sandbox.exports as {
      CreateProjectModal: () => RenderNode
    }).CreateProjectModal

    const render = (): RenderNode => {
      cursor = 0
      return CreateProjectModal()
    }

    let tree = render()
    const checkboxes = findNodes(tree, (node) =>
      node.type === 'input' && node.props?.type === 'checkbox' && typeof node.props?.onChange === 'function'
    )
    expect(checkboxes).toHaveLength(2)
    for (const checkbox of checkboxes) {
      ;(checkbox.props?.onChange as () => void)()
    }
    tree = render()
    const adoptSelected = findNodes(tree, (node) =>
      node.type === 'button' && node.props?.children === 'createProject.adoptSelectedWorkstreams'
    )[0]
    expect(adoptSelected).toBeDefined()
    expect(adoptSelected.props?.disabled).toBe(false)
    ;(adoptSelected.props?.onClick as () => void)()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(createWorkspaceOneStep).toHaveBeenCalledWith({
      root: '/workspace',
      repoIds: ['repo-1'],
      adoptWorkstreamIds: ['ws_1', 'ws_2'],
      activateWorkstreamId: 'ws_1'
    })
    expect(addWorkspaceRepo).not.toHaveBeenCalled()
    expect(showToast).not.toHaveBeenCalled()
    expect(findNodes(tree, (node) =>
      node.type === 'button' && node.props?.children === 'createProject.addAnotherRepo'
    )).toHaveLength(0)
  })

  it('passes selected remote repositories atomically into createWorkspaceOneStep', async () => {
    const showToast = vi.fn()
    const createWorkspaceOneStep = vi.fn(async () => ({
      workspace: { root: '/workspace' },
      workstream: { id: 'ws_1' },
      workspaces: []
    }))
    const addWorkspaceRepo = vi.fn(async () => {})
    const state = {
      snapshot: { accounts: [], repos: [], repoLocalPaths: {} },
      createProjectOpen: true,
      createProjectInitialRoot: null,
      setCreateProjectOpen: vi.fn(),
      setSettingsOpen: vi.fn(),
      createWorkspaceOneStep,
      addWorkspaceRepo,
      refreshAccountRepos: vi.fn(),
      showToast
    }
    const inspection = {
      root: '/workspace',
      name: 'workspace',
      repos: [],
      repoCount: 0,
      repoDetection: 'none' as const,
      initialized: true,
      legacy: false,
      existingWorkstreams: [
        { id: 'ws_1', name: 'One', alreadyShown: false, active: false }
      ],
      suggestedWorkstreamName: 'workspace',
      isShown: false
    }
    const pendingRemote = {
      owner: 'org-a',
      repo: 'api',
      name: 'api',
      accountLogin: 'alice'
    }
    const initialHookValues: unknown[] = [
      '/workspace',
      inspection,
      false,
      null,
      [],
      ['ws_1'],
      false,
      [pendingRemote],
      'Fresh workstream',
      '',
      false,
      null
    ]
    const hooks: unknown[] = []
    let cursor = 0
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const modules: Record<string, unknown> = {
      react: {
        useState: (initial: unknown) => {
          const index = cursor++
          if (!(index in hooks)) hooks[index] = initialHookValues[index] ?? initial
          return [hooks[index], (next: unknown) => {
            hooks[index] = typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(hooks[index])
              : next
          }]
        },
        useEffect: () => {},
        useMemo: (factory: () => unknown) => factory(),
        useRef: (initial: unknown) => ({ current: initial })
      },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'lucide-react': {
        ChevronDown: 'ChevronDown',
        ChevronRight: 'ChevronRight',
        FolderOpen: 'FolderOpen',
        Plus: 'Plus',
        X: 'X'
      },
      '../../../shared/workspace-model': workspaceModel,
      '../../../shared/remote-repos': remoteRepos,
      '../hooks/useEscapeLayer': { useEscapeLayer: () => {} },
      './RemoteRepoPicker': { RemoteRepoPicker: 'RemoteRepoPicker' },
      '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
      '../store/useRailStore': { useRailStore: () => state }
    }
    const sandbox: Record<string, unknown> = {
      exports: {},
      require: (name: string) => modules[name],
      window: {
        rail: {
          workspaces: { inspect: vi.fn() },
          pickLocalDirectory: vi.fn()
        }
      }
    }
    const source = readFileSync(resolve(componentsDir, 'CreateProjectModal.tsx'), 'utf8')
    vm.runInNewContext(transpile(source), sandbox)
    const CreateProjectModal = (sandbox.exports as {
      CreateProjectModal: () => RenderNode
    }).CreateProjectModal
    const render = (): RenderNode => {
      cursor = 0
      return CreateProjectModal()
    }
    const tree = render()
    const adoptSelected = findNodes(tree, (node) =>
      node.type === 'button' && node.props?.children === 'createProject.adoptSelectedWorkstreams'
    )[0]
    expect(adoptSelected).toBeDefined()
    ;(adoptSelected.props?.onClick as () => void)()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(createWorkspaceOneStep).toHaveBeenCalledWith({
      root: '/workspace',
      repoIds: [],
      remoteRepos: [{
        name: 'api',
        github: {
          owner: 'org-a',
          repo: 'api',
          accountLogin: 'alice',
          provider: 'github'
        }
      }],
      adoptWorkstreamIds: ['ws_1'],
      activateWorkstreamId: 'ws_1'
    })
    expect(addWorkspaceRepo).not.toHaveBeenCalled()
  })
})
