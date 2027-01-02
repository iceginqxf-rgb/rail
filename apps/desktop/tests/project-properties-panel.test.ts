import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as remoteRepos from '../src/shared/remote-repos'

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

describe('ProjectPropertiesPanel repository actions', () => {
  it('keeps remote repository linking but removes the local repository folder button', () => {
    const pickLocalDirectory = vi.fn()
    const hooks: unknown[] = []
    let cursor = 0
    const state = {
      snapshot: { accounts: [], repos: [], repoLocalPaths: {} },
      osUsername: 'tester',
      loadOsIdentity: vi.fn(),
      addWorkspaceRepo: vi.fn(async () => {}),
      removeWorkspaceRepo: vi.fn(async () => {}),
      removeWorkspace: vi.fn(async () => {}),
      relocateWorkspace: vi.fn(async () => {}),
      relocationCandidates: vi.fn(async () => []),
      refreshAccountRepos: vi.fn(async () => {}),
      setSettingsOpen: vi.fn(),
      showToast: vi.fn()
    }
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const modules: Record<string, unknown> = {
      react: {
        useState: (initial: unknown) => {
          const index = cursor++
          if (!(index in hooks)) hooks[index] = initial
          return [hooks[index], (next: unknown) => {
            hooks[index] = typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(hooks[index])
              : next
          }]
        },
        useEffect: () => {}
      },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'lucide-react': {
        ExternalLink: 'ExternalLink',
        FolderGit2: 'FolderGit2',
        FolderOpen: 'FolderOpen',
        FolderSearch: 'FolderSearch',
        MapPin: 'MapPin',
        Plus: 'Plus',
        Trash2: 'Trash2',
        UserRound: 'UserRound',
        X: 'X'
      },
      '../../../shared/remote-repos': remoteRepos,
      './AccountAvatar': { PlatformIcon: 'PlatformIcon' },
      './ProjectIcon': { WorkspaceBadgeIcon: 'WorkspaceBadgeIcon' },
      './RemoteRepoPicker': { RemoteRepoPicker: 'RemoteRepoPicker' },
      './TaskIssueLinker': { TaskIssueLinker: 'TaskIssueLinker' },
      '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
      '../store/useRailStore': { useRailStore: () => state }
    }
    const sandbox: Record<string, unknown> = {
      exports: {},
      require: (name: string) => modules[name],
      window: {
        rail: {
          pickLocalDirectory,
          openLocalDirectory: vi.fn(),
          openExternal: vi.fn()
        }
      }
    }
    const source = readFileSync(resolve(componentsDir, 'ProjectPropertiesPanel.tsx'), 'utf8')
    vm.runInNewContext(transpile(source), sandbox)
    const Panel = (sandbox.exports as {
      ProjectPropertiesPanel: (input: Record<string, unknown>) => unknown
    }).ProjectPropertiesPanel
    const tree = Panel({
      workspace: {
        root: '/workspace',
        name: 'Workspace',
        icon: 'terminal',
        color: 'forest',
        githubRepos: ['org/remote'],
        repos: [
          { id: 'legacy-local', name: 'legacy-local', path: 'legacy-local' },
          {
            id: 'org-remote',
            name: 'remote',
            github: { owner: 'org', repo: 'remote', accountLogin: 'alice' }
          }
        ]
      },
      workstream: { id: 'ws_default', name: 'Default' }
    })

    const buttons = findNodes(tree, (node) => node.type === 'button')
    const labels = buttons.map((button) => textContent(button.props?.children))
    expect(labels.some((label) => label.includes('properties.addLocalRepo'))).toBe(false)
    expect(labels.some((label) => label.includes('properties.linkRemoteRepo'))).toBe(true)
    expect(labels.filter((label) => label.includes('properties.linkRemoteRepo'))).toHaveLength(1)
    expect(textContent(tree)).toContain('legacy-local')
    expect(textContent(tree)).toContain('org/remote')
    expect(pickLocalDirectory).not.toHaveBeenCalled()
  })
})
