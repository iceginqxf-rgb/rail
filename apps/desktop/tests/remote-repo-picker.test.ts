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
  if (current.props && 'children' in current.props) {
    findNodes(current.props.children, predicate, out)
  }
  return out
}

function renderPicker(props: Record<string, unknown>): RenderNode {
  const hooks: unknown[] = []
  let cursor = 0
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
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': {
      RefreshCw: 'RefreshCw',
      Search: 'Search',
      X: 'X'
    },
    '../../../shared/remote-repos': remoteRepos,
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    './AccountRepoLabel': { AccountRepoLabel: 'AccountRepoLabel' }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name]
  }
  const source = readFileSync(resolve(componentsDir, 'RemoteRepoPicker.tsx'), 'utf8')
  vm.runInNewContext(transpile(source), sandbox)
  const RemoteRepoPicker = (sandbox.exports as {
    RemoteRepoPicker: (input: Record<string, unknown>) => RenderNode
  }).RemoteRepoPicker
  return RemoteRepoPicker({
    accounts: [],
    repos: [],
    selected: [],
    onChange: vi.fn(),
    ...props
  })
}

describe('RemoteRepoPicker authorized catalog only', () => {
  it('shows only a settings prompt when no enabled account exists and has no manual input or extra form', () => {
    const onOpenSettings = vi.fn()
    const tree = renderPicker({
      accounts: [{ login: 'disabled', avatarUrl: '', enabled: false }],
      onOpenSettings
    })
    expect(findNodes(tree, (node) =>
      node.props?.children === 'createProject.remoteNoAccounts'
    )).toHaveLength(1)
    const settingsButton = findNodes(tree, (node) =>
      node.type === 'button' && node.props?.children === 'createProject.remoteOpenSettings'
    )
    expect(settingsButton).toHaveLength(1)
    ;(settingsButton[0].props?.onClick as () => void)()
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(findNodes(tree, (node) => node.type === 'form')).toHaveLength(0)
    expect(findNodes(tree, (node) => node.type === 'input')).toHaveLength(0)
    expect(findNodes(tree, (node) =>
      node.props?.placeholder === 'createProject.remoteManualPlaceholder' ||
      node.props?.children === 'createProject.remoteManualAdd'
    )).toHaveLength(0)
  })

  it('selects only repositories from the enabled account catalog without manual owner/repo entry', () => {
    const onChange = vi.fn()
    const tree = renderPicker({
      accounts: [
        { login: 'alice', avatarUrl: 'https://avatars/alice', enabled: true },
        { login: 'bob', avatarUrl: '', enabled: false }
      ],
      repos: [
        { id: 'R_api', accountLogin: 'alice', nameWithOwner: 'org/api', isPrivate: false, updatedAt: '2027-01-01' },
        { id: 'R_hidden', accountLogin: 'bob', nameWithOwner: 'org/hidden', isPrivate: false, updatedAt: '2027-01-01' }
      ],
      onChange
    })
    const inputs = findNodes(tree, (node) => node.type === 'input')
    expect(inputs).toHaveLength(2)
    expect(inputs.filter((node) => node.props?.type === 'checkbox')).toHaveLength(1)
    expect(tree.props?.children).toBeDefined()
    const labels = findNodes(tree, (node) => node.type === 'AccountRepoLabel')
    expect(labels).toHaveLength(1)
    expect(labels[0].props).toMatchObject({ login: 'alice', repoName: 'api' })
    expect(findNodes(tree, (node) => node.type === 'form')).toHaveLength(0)
    expect(findNodes(tree, (node) =>
      node.props?.children === 'createProject.remoteManualAdd' ||
      node.props?.placeholder === 'createProject.remoteManualPlaceholder'
    )).toHaveLength(0)

    const checkbox = inputs.find((node) => node.props?.type === 'checkbox')!
    ;(checkbox.props?.onChange as () => void)()
    expect(onChange).toHaveBeenCalledWith([{
      owner: 'org',
      repo: 'api',
      name: 'api',
      accountLogin: 'alice',
      isPrivate: false
    }])
  })

  it('shows shared repositories for both enabled accounts and keeps one selection per owner/repo', () => {
    const onChange = vi.fn()
    const sharedAccounts = [
      { login: 'alice', avatarUrl: 'https://avatars/alice', enabled: true },
      { login: 'bob', avatarUrl: 'https://avatars/bob', enabled: true }
    ]
    const sharedRepos = [
      { id: 'R_disabled', accountLogin: 'disabled', nameWithOwner: 'org/shared', isPrivate: false },
      { id: 'R_alice', accountLogin: 'alice', nameWithOwner: 'org/shared', isPrivate: false },
      { id: 'R_bob', accountLogin: 'bob', nameWithOwner: 'org/shared', isPrivate: true }
    ]
    const tree = renderPicker({
      accounts: sharedAccounts,
      repos: sharedRepos,
      onChange
    })
    const labels = findNodes(tree, (node) => node.type === 'AccountRepoLabel')
    expect(labels.map((label) => label.props)).toEqual([
      expect.objectContaining({ login: 'alice', repoName: 'shared' }),
      expect.objectContaining({ login: 'bob', repoName: 'shared' })
    ])
    const checkboxes = findNodes(tree, (node) =>
      node.type === 'input' && node.props?.type === 'checkbox')
    expect(checkboxes).toHaveLength(2)
    ;(checkboxes[0].props?.onChange as () => void)()
    expect(onChange).toHaveBeenLastCalledWith([{
      owner: 'org',
      repo: 'shared',
      name: 'shared',
      accountLogin: 'alice',
      isPrivate: false
    }])

    const selectedAlice = [{
      owner: 'org',
      repo: 'shared',
      name: 'shared',
      accountLogin: 'alice',
      isPrivate: false
    }]
    const withAlice = renderPicker({
      accounts: sharedAccounts,
      repos: sharedRepos,
      selected: selectedAlice,
      onChange
    })
    const aliceSelectedCheckboxes = findNodes(withAlice, (node) =>
      node.type === 'input' && node.props?.type === 'checkbox')
    expect(aliceSelectedCheckboxes.map((node) => node.props?.checked)).toEqual([true, false])
    ;(aliceSelectedCheckboxes[1].props?.onChange as () => void)()
    expect(onChange).toHaveBeenLastCalledWith([{
      owner: 'org',
      repo: 'shared',
      name: 'shared',
      accountLogin: 'bob',
      isPrivate: true
    }])

    const duplicates = renderPicker({
      accounts: sharedAccounts,
      repos: sharedRepos,
      selected: [
        ...selectedAlice,
        { owner: 'org', repo: 'shared', name: 'shared', accountLogin: 'bob', isPrivate: true }
      ],
      onChange
    })
    expect(findNodes(duplicates, (node) =>
      node.type === 'button' && node.props?.['aria-label'] === 'common.remove')).toHaveLength(1)
  })

  it('keeps same-repository accounts selectable when the linked main checkout uses another account', () => {
    const onChange = vi.fn()
    const accounts = [
      { login: 'alice', avatarUrl: '', enabled: true },
      { login: 'bob', avatarUrl: '', enabled: true }
    ]
    const repos = [
      { id: 'R_alice', accountLogin: 'alice', nameWithOwner: 'org/shared', isPrivate: false },
      { id: 'R_bob', accountLogin: 'bob', nameWithOwner: 'org/shared', isPrivate: false }
    ]
    const tree = renderPicker({
      accounts,
      repos,
      linkedRepos: [{
        id: 'org-shared',
        name: 'shared',
        path: '.',
        github: { owner: 'org', repo: 'shared', accountLogin: 'alice', provider: 'github' }
      }],
      onChange
    })
    const checkboxes = findNodes(tree, (node) =>
      node.type === 'input' && node.props?.type === 'checkbox')
    expect(checkboxes.map((node) => ({
      checked: node.props?.checked,
      disabled: node.props?.disabled
    }))).toEqual([
      { checked: true, disabled: true },
      { checked: false, disabled: false }
    ])
    ;(checkboxes[1].props?.onChange as () => void)()
    expect(onChange).toHaveBeenLastCalledWith([{
      owner: 'org',
      repo: 'shared',
      name: 'shared',
      accountLogin: 'bob',
      isPrivate: false
    }])

    const legacyTree = renderPicker({ accounts, repos, linkedRepos: ['org/shared'], onChange })
    const legacyCheckboxes = findNodes(legacyTree, (node) =>
      node.type === 'input' && node.props?.type === 'checkbox')
    expect(legacyCheckboxes.map((node) => node.props?.disabled)).toEqual([false, false])
  })
})
