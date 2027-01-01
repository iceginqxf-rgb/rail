import { normalizeRepoKey } from './agent-dispatch'
import type { RailProject, WorkstreamProject } from './types'

const views = ['overview', 'activity', 'tasks', 'agents', 'inbox', 'prs', 'files'] as const
export type ProjectView = typeof views[number]
const primary: ProjectView[] = ['tasks', 'agents', 'inbox']

export function projectTabs(width: number): { visible: readonly ProjectView[]; overflow: ProjectView[] } {
  return width < 640
    ? { visible: primary, overflow: views.filter(view => !primary.includes(view)) }
    : { visible: views, overflow: [] }
}

// Never guess a binding from the board title or an arbitrary issue in a multi-repo board.
export function workspaceForBoard(
  project: Pick<RailProject, 'id' | 'number' | 'defaultRepoNameWithOwner'>,
  paths: Record<string, string>,
  workspaces: WorkstreamProject[]
): WorkstreamProject | undefined {
  if (!project.defaultRepoNameWithOwner) return
  const repo = normalizeRepoKey(project.defaultRepoNameWithOwner)
  return workspaces.find(w => w.board && w.board.path === paths[repo] &&
    w.board.id === project.id && w.board.number === project.number && normalizeRepoKey(w.board.repo) === repo)
}

// Private tasks and a GitHub board can share one checkout. Keep both destinations,
// but never infer a remote board just from the directory or project title.
export function sidebarProjects(
  workspaces: WorkstreamProject[], projects: RailProject[], paths: Record<string, string>, logins: string[]
) {
  const boards = projects.filter(p => !p.closed && logins.includes(p.accountLogin) &&
    p.defaultRepoNameWithOwner && paths[normalizeRepoKey(p.defaultRepoNameWithOwner)])
  const local: WorkstreamProject[] = []
  const hosts = new Map<string, WorkstreamProject[]>()
  for (const w of workspaces) {
    if (boards.some(p => workspaceForBoard(p, paths, [w]))) continue
    const owner = w.hostBoard?.repo.split('/')[0].toLowerCase()
    const login = logins.find(l => l.toLowerCase() === owner) ?? owner
    if (login) {
      const group = hosts.get(login) ?? []
      group.push(w)
      hosts.set(login, group)
    } else if (w.source === 'local' || w.native || w.hostBoard) {
      local.push(w)
    }
  }
  return { local, hosts, boards }
}
