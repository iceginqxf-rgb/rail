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
  project: Pick<RailProject, 'defaultRepoNameWithOwner'>,
  paths: Record<string, string>,
  workspaces: WorkstreamProject[]
): WorkstreamProject | undefined {
  if (!project.defaultRepoNameWithOwner) return
  const repo = normalizeRepoKey(project.defaultRepoNameWithOwner)
  return workspaces.find(w => w.workspaceRoot === paths[repo] ||
    (w.source === 'github' && normalizeRepoKey(w.name) === repo))
}
