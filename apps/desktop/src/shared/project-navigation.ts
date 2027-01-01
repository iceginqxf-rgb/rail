import { normalizeRepoKey } from './agent-dispatch'
import type { LocalBoard, ProjectChoice, RailProject, WorkstreamProject } from './types'

const views = ['overview', 'activity', 'tasks', 'agents', 'inbox', 'prs', 'files'] as const
export type ProjectView = typeof views[number]
const primary: ProjectView[] = ['tasks', 'agents', 'inbox']

export function projectTabs(width: number): { visible: readonly ProjectView[]; overflow: ProjectView[] } {
  return width < 640
    ? { visible: primary, overflow: views.filter(view => !primary.includes(view)) }
    : { visible: views, overflow: [] }
}

type BoardRef = Pick<RailProject, 'id' | 'number' | 'defaultRepoNameWithOwner'> &
  Partial<Pick<RailProject, 'accountLogin' | 'url'>>

export function boardOwner(project: Pick<BoardRef, 'url' | 'accountLogin'>): string | undefined {
  return project.url?.match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\//i)?.[1] ?? project.accountLogin
}

// A repository can link projects with equal numbers under different owners.
export function uniqueCachedBoard(projects: RailProject[], repo: string, number?: number) {
  const matches = projects.filter(p => !p.closed && p.defaultRepoNameWithOwner?.toLowerCase() === repo.toLowerCase() &&
    (!number || p.number === number))
  // Distinguish an ambiguous catalog from a checkout with no cached board.
  return matches.length > 1 ? null : matches[0]
}

// null requires a deliberate choice. The empty string selects creation.
export function initialBoardChoice(boards: ProjectChoice[], known?: LocalBoard, projects: RailProject[] = []): string | null {
  if (!known) return boards[0]?.id ?? ''
  const id = known.id || (!known.owner && known.number > 0 && known.repo
    ? uniqueCachedBoard(projects, known.repo, known.number)?.id : undefined)
  return boards.find(b => id ? b.id === id :
    known.owner && b.number === known.number && boardOwner(b)?.toLowerCase() === known.owner.toLowerCase()
  )?.id ?? null
}

export function matchesBoard(project: BoardRef, board: LocalBoard): boolean {
  const owner = boardOwner(project)
  return !!(board.id || board.owner) && !!project.defaultRepoNameWithOwner &&
    normalizeRepoKey(project.defaultRepoNameWithOwner) === normalizeRepoKey(board.repo) &&
    (board.number ? project.number === board.number : !!board.id) && (!board.id || board.id === project.id) &&
    (!board.owner || (owner ? board.owner.toLowerCase() === owner.toLowerCase() : !!board.id))
}

export type KnownAccountRef = string | { login?: string | null }

// An organization can own a board that Rail reads through a personal account.
export function boardAccountLogin(
  board: LocalBoard,
  projects: readonly Partial<Pick<RailProject, 'id' | 'number' | 'accountLogin' | 'url'>>[],
  knownAccounts: readonly (KnownAccountRef | null | undefined)[] = []
): string | undefined {
  const cached = projects.find(p => board.id ? p.id === board.id :
    board.number > 0 && board.number === p.number && !!board.owner &&
    boardOwner(p)?.toLowerCase() === board.owner.toLowerCase())
  const direct = cached?.accountLogin?.trim() || board.accountLogin?.trim()
  if (direct) return direct
  const owner = board.owner?.trim() || board.repo?.trim().split('/')[0]?.trim()
  if (!owner) return undefined
  for (const account of knownAccounts) {
    const login = (typeof account === 'string' ? account : account?.login)?.trim()
    if (login && login.toLowerCase() === owner.toLowerCase()) return login
  }
  return undefined
}

export function hostEntry(board: LocalBoard): string {
  // Resolving an owner/number binding must not invalidate the open tab or its watcher.
  const owner = board.owner?.toLowerCase()
  return 'host:' + JSON.stringify([owner && board.number ? null : board.id, board.number, board.repo.toLowerCase(), owner])
}

// Follow a host switch only for an already selected host entry. Private tabs stay private.
export function currentHostEntry(workspaces: WorkstreamProject[], root: string | null) {
  const board = workspaces.find(w => w.workspaceRoot === root)?.hostBoard
  return board && hostEntry(board)
}

// Never guess a binding from the board title or an arbitrary issue in a multi-repo board.
export function workspaceForBoard(
  project: BoardRef,
  paths: Record<string, string>,
  workspaces: WorkstreamProject[]
): WorkstreamProject | undefined {
  if (!project.defaultRepoNameWithOwner) return
  const repo = normalizeRepoKey(project.defaultRepoNameWithOwner)
  return workspaces.find(w => w.board && w.board.path === paths[repo] &&
    matchesBoard(project, w.board))
}

// Keep the open tab on the same checkout when the host changes its task source.
export function retainedWorkspace(
  project: BoardRef, paths: Record<string, string>, previous: WorkstreamProject[], next: WorkstreamProject[],
  projects: (BoardRef & { closed?: boolean })[] = []
) {
  if (workspaceForBoard(project, paths, next)) return
  const prior = workspaceForBoard(project, paths, previous)
  if (!prior) return
  const retained = next.find(w => w.workspaceRoot === prior.workspaceRoot)
  if (!retained) return
  const board = retained.hostBoard
  const same = board && (board.id ? board.id === project.id : matchesBoard(project, board))
  if (!same && !retained.native) {
    const replacement = projects.find(p => !p.closed && workspaceForBoard(p, paths, [retained]))
    if (replacement) return { activeNav: 'project' as const, selectedProjectId: replacement.id,
      selectedIssueItemId: null, localRoot: null, localBoardId: undefined }
    if (!board && retained.source !== 'local') return
  }
  return { activeNav: 'local' as const, localRoot: retained.workspaceRoot,
    localBoardId: board && (same || !retained.native) ? hostEntry(board) : undefined,
    selectedProjectId: null, selectedIssueItemId: null }
}

// Private tasks and a GitHub board can share one checkout. Keep both destinations,
// but never infer a remote board just from the directory or project title.
export function sidebarProjects(
  workspaces: WorkstreamProject[], projects: RailProject[], paths: Record<string, string>, logins: string[],
  disabledLogins: string[] = []
) {
  const boards = projects.filter(p => !p.closed && logins.includes(p.accountLogin) &&
    workspaceForBoard(p, paths, workspaces))
  const local: WorkstreamProject[] = []
  const hosts = new Map<string, WorkstreamProject[]>()
  for (const w of workspaces) {
    if (w.native || (w.source === 'local' && !w.hostBoard)) local.push(w)
    if (!w.hostBoard || projects.some(p => !p.closed && workspaceForBoard(p, paths, [w]))) continue
    const owner = (boardAccountLogin(w.hostBoard, projects) || w.hostBoard.owner ||
      w.hostBoard.repo.split('/')[0] || 'GitHub').toLowerCase()
    if (disabledLogins.some(login => login.toLowerCase() === owner)) continue
    const login = logins.find(l => l.toLowerCase() === owner) ?? owner
    if (login) {
      const group = hosts.get(login) ?? []
      group.push(w)
      hosts.set(login, group)
    }
  }
  return { local, hosts, boards }
}
