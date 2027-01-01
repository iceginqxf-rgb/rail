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

// null requires a deliberate choice. The empty string selects creation.
export function initialBoardChoice(boards: ProjectChoice[], known?: LocalBoard): string | null {
  if (!known) return boards[0]?.id ?? ''
  return boards.find(b => known.id ? b.id === known.id :
    known.owner && b.number === known.number && boardOwner(b)?.toLowerCase() === known.owner.toLowerCase()
  )?.id ?? null
}

export function matchesBoard(project: BoardRef, board: LocalBoard): boolean {
  const owner = boardOwner(project)
  return !!project.defaultRepoNameWithOwner &&
    normalizeRepoKey(project.defaultRepoNameWithOwner) === normalizeRepoKey(board.repo) &&
    (board.number ? project.number === board.number : !!board.id) && (!board.id || board.id === project.id) &&
    (!board.owner || (owner ? board.owner.toLowerCase() === owner.toLowerCase() : !!board.id))
}

// An organization can own a board that Rail reads through a personal account.
export function boardAccountLogin(board: LocalBoard, projects: RailProject[]): string {
  const cached = projects.find(p => board.id ? p.id === board.id :
    board.number > 0 && board.number === p.number && !!board.owner &&
    boardOwner(p)?.toLowerCase() === board.owner.toLowerCase())
  return cached?.accountLogin || board.owner || board.repo.split('/')[0] || 'GitHub'
}

export function hostEntry(board: LocalBoard): string {
  // Resolving an owner/number binding must not invalidate the open tab or its watcher.
  const owner = board.owner?.toLowerCase()
  return 'host:' + JSON.stringify([owner && board.number ? null : board.id, board.number, board.repo.toLowerCase(), owner])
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
    const owner = boardAccountLogin(w.hostBoard, projects).toLowerCase()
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
