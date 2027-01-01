import { GitHubProjectSync } from '@rail/core/github/github-sync'
import { defaultGitHubProjectConfig, WorkstreamStore } from '@rail/core/storage'
import type { GitHubProjectConfig } from '@rail/core/types'
import type { ProjectField, RailProject } from '../shared/types'
import type { RailDatabase } from './db'
import { hasLocalBinding, projectRoot } from './local-projects'

const priorities: Record<string, string> = { P0: 'Urgent', P1: 'High', P2: 'Medium', P3: 'Low' }

export function boardConfig(
  project: Pick<RailProject, 'id' | 'number' | 'title' | 'url' | 'statusFieldId' | 'priorityFieldId'>,
  fields: ProjectField[], fullName: string, login: string
): GitHubProjectConfig {
  const [owner, repo] = fullName.split('/')
  const status = fields.find(f => f.id === project.statusFieldId)
  const priority = fields.find(f => f.id === project.priorityFieldId)
  const statusColumns = status?.options.map(({ id, name }) => ({ id, name }))
  return {
    ...defaultGitHubProjectConfig(), enabled: true, owner, repo,
    projectOwner: project.url.match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\//i)?.[1] ?? login,
    previousRepo: undefined, projectNumber: project.number, projectId: project.id, projectTitle: project.title,
    statusFieldId: status?.id, statusColumns,
    statusOptions: statusColumns && Object.fromEntries(statusColumns.map(o => [o.name, o.id])),
    priorityFieldId: priority?.id,
    priorityOptions: Object.fromEntries((priority?.options ?? []).map(o => [priorities[o.name] ?? o.name, o.id]))
  }
}

// Reuse the completed desktop board read. No second network call or implicit push from the host.
export function publishBoardTasks(db: RailDatabase, project: RailProject): void {
  const paths = db.listRepoLocalPaths()
  const repo = project.defaultRepoNameWithOwner?.toLowerCase()
  if (!repo || !hasLocalBinding(project, paths)) return
  const issues = db.listIssues().filter(i => i.projectId === project.id && i.number > 0 && !i.pendingSync)
  if (!issues.length) return
  const store = new WorkstreamStore({
    workspaceRoot: projectRoot(paths[repo]), followProjectHost: true, createIfMissing: false
  })
  const current = store.getState().githubProject
  if (current.projectId && current.projectId !== project.id) return
  // A host may have bound by number only. A newly added option can also precede a catalog refresh.
  const options = new Map((current.statusColumns ?? Object.entries(current.statusOptions ?? {})
    .map(([name, id]) => ({ name, id }))).map(o => [o.id, o.name]))
  const knownCount = options.size
  for (const issue of issues) {
    if (issue.statusOptionId && !options.has(issue.statusOptionId)) options.set(issue.statusOptionId, issue.statusName)
  }
  if (options.size !== knownCount || !current.projectId) {
    store.updateState(state => {
      const binding = state.githubProject
      if (state.taskSource !== 'github_project' || !binding.enabled || binding.projectId !== current.projectId ||
          binding.projectNumber !== current.projectNumber || binding.owner !== current.owner || binding.repo !== current.repo) {
        throw new Error('Workspace board changed')
      }
      return { githubProject: {
        ...binding, projectId: project.id, statusFieldId: binding.statusFieldId ?? project.statusFieldId ?? undefined,
        statusColumns: [...options].map(([id, name]) => ({ id, name })),
        statusOptions: Object.fromEntries([...options].map(([id, name]) => [name, id]))
      } }
    })
  }
  const result = new GitHubProjectSync(store).applyRemoteItems(issues.map(i => ({
    itemId: i.projectItemId, issueNodeId: i.issueId, number: i.number, title: i.title, body: i.body,
    url: i.url, repo: i.repoNameWithOwner, state: i.state, stateReason: i.stateReason ?? undefined,
    statusOptionId: i.statusOptionId, statusName: i.statusName,
    priorityName: i.priorityName ? priorities[i.priorityName] ?? i.priorityName : undefined
  })))
  if (result.errors.length) throw new Error(result.errors[0].error)
}
