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
export function publishBoardTasks(db: RailDatabase, project: RailProject, freshStatus?: ProjectField): void {
  const paths = db.listRepoLocalPaths()
  const repo = project.defaultRepoNameWithOwner?.toLowerCase()
  if (!repo || !hasLocalBinding(project, paths)) return
  const fields = db.listProjectFields().filter(f => f.projectId === project.id)
  const cached = fields.find(f => f.id === project.statusFieldId) ??
    fields.find(f => f.dataType === 'SINGLE_SELECT' && f.name.toLowerCase() === 'status')
  const status = freshStatus ?? cached
  if (freshStatus && (freshStatus.id !== project.statusFieldId || JSON.stringify(freshStatus) !== JSON.stringify(cached))) {
    db.replaceAccountProjects(project.accountLogin, [{
      ...(db.listProjects().find(p => p.id === project.id) ?? project), statusFieldId: freshStatus.id,
      fields: [...fields.filter(f => f.id !== project.statusFieldId && f.id !== freshStatus.id), freshStatus]
    }], 'upsert')
  }
  const issues = db.listIssues().filter(i => i.projectId === project.id && i.number > 0 && !i.pendingSync)
  if (!issues.length && !status) return
  const store = new WorkstreamStore({
    workspaceRoot: projectRoot(paths[repo]), followProjectHost: true, createIfMissing: false
  })
  const current = store.getState().githubProject
  if (current.projectId && current.projectId !== project.id) return
  // A full field includes empty columns. Never merge deleted options back from the old binding.
  const options = new Map((status?.options ?? current.statusColumns ?? Object.entries(current.statusOptions ?? {})
    .map(([name, id]) => ({ name, id }))).map(o => [o.id, o.name]))
  if (!status) {
    for (const issue of issues) if (issue.statusOptionId) options.set(issue.statusOptionId, issue.statusName)
  }
  const statusFieldId = status?.id ?? project.statusFieldId ?? current.statusFieldId
  const statusColumns = [...options].map(([id, name]) => ({ id, name }))
  const statusOptions = Object.fromEntries(statusColumns.map(o => [o.name, o.id]))
  if (!current.projectId || current.statusFieldId !== statusFieldId ||
      JSON.stringify(current.statusColumns) !== JSON.stringify(statusColumns) ||
      JSON.stringify(current.statusOptions) !== JSON.stringify(statusOptions)) {
    store.updateState(state => {
      const binding = state.githubProject
      if (state.taskSource !== 'github_project' || !binding.enabled || binding.projectId !== current.projectId ||
          binding.projectNumber !== current.projectNumber || binding.projectOwner !== current.projectOwner ||
          binding.owner !== current.owner || binding.repo !== current.repo) {
        throw new Error('Workspace board changed')
      }
      return { githubProject: {
        ...binding, projectId: project.id, statusFieldId, statusColumns, statusOptions
      } }
    })
  }
  // A retained local card may still refer to a removed option while its refresh is pending.
  const resolved = issues.filter(i => !i.statusOptionId || options.has(i.statusOptionId))
  if (!resolved.length) return
  const result = new GitHubProjectSync(store).applyRemoteItems(resolved.map(i => ({
    itemId: i.projectItemId, issueNodeId: i.issueId, number: i.number, title: i.title, body: i.body,
    url: i.url, repo: i.repoNameWithOwner, state: i.state, stateReason: i.stateReason ?? undefined,
    statusOptionId: i.statusOptionId, statusName: i.statusName,
    priorityName: i.priorityName ? priorities[i.priorityName] ?? i.priorityName : undefined
  })))
  if (result.errors.length) throw new Error(result.errors[0].error)
}
