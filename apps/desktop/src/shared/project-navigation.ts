const views = ['overview', 'activity', 'tasks', 'agents', 'inbox', 'prs', 'files'] as const
export type ProjectView = typeof views[number]
const primary: ProjectView[] = ['tasks', 'agents', 'inbox']

export function projectTabs(width: number): { visible: readonly ProjectView[]; overflow: ProjectView[] } {
  return width < 640
    ? { visible: primary, overflow: views.filter(view => !primary.includes(view)) }
    : { visible: views, overflow: [] }
}

export const PROJECT_VIEWS = views
