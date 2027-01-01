import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildActivityProgress,
  buildOverviewConfigModel,
  boardIdentityMatches,
  buildProjectPropertiesModel,
  buildRelocationCandidates,
  DEFAULT_PROJECT_ICON,
  formatWorkerProfileSummary,
  isProjectIconId,
  localWorkspaceProject,
  migrateProjectIconKey,
  normalizeProjectIconId,
  orchestratorHostLabel,
  parseProjectIcons,
  PROJECT_ICON_IDS,
  projectIconFor,
  projectModeLabelKey,
  recoveryCandidatesFor,
  resolveAutoSyncState,
  resolveHostAutoSyncState,
  resolveViewerIdentity,
  statusDisplayLabel,
  statusEntriesFromBrief,
  statusEntriesFromIssues,
  statusFilterCondition,
  statusJumpState,
  withProjectIcon,
  withWorkstreamStatusFilters,
  workstreamStatusSelections,
  type BriefBoardLike
} from '../src/shared/project-views'
import { applyIssueFilters } from '../src/shared/issue-filters'
import { translate } from '../../../packages/ui/i18n/translate'
import { labelledColumns } from '../../../packages/ui/utils/task-columns'
import type {
  ProjectFieldOption,
  RailIssue,
  RailProject,
  WorkstreamProject
} from '../src/shared/types'

function project(overrides: Partial<RailProject> = {}): RailProject {
  return {
    id: 'PVT_project_1',
    accountLogin: 'octocat',
    number: 8,
    title: 'Rail',
    shortDescription: '',
    url: 'https://github.com/orgs/acme/projects/8',
    closed: false,
    defaultRepoId: 'R_1',
    defaultRepoNameWithOwner: 'acme/rail',
    statusFieldId: 'status',
    priorityFieldId: 'priority',
    updatedAt: '2026-01-02T00:00:00Z',
    itemCount: 4,
    syncedAt: null,
    ...overrides
  }
}

function issue(statusName: string, state: 'OPEN' | 'CLOSED' = 'OPEN', n = 1): RailIssue {
  return {
    projectItemId: `PVTI_${n}`,
    issueId: `I_${n}`,
    projectId: 'PVT_project_1',
    accountLogin: 'octocat',
    repoId: 'R_1',
    repoNameWithOwner: 'acme/rail',
    number: n,
    title: `Issue ${n}`,
    body: '',
    url: `https://github.com/acme/rail/issues/${n}`,
    state,
    stateReason: null,
    statusOptionId: null,
    statusName,
    priorityOptionId: null,
    priorityName: null,
    parentIssueId: null,
    subIssuesTotal: 0,
    subIssuesCompleted: 0,
    commentsCount: 0,
    labelsJson: '[]',
    assigneesJson: '[]',
    updatedAt: `2026-01-0${n}T00:00:00Z`,
    pendingSync: false
  }
}

function localWorkspace(overrides: Partial<WorkstreamProject> = {}): WorkstreamProject {
  return {
    workspaceRoot: '/tmp/private-project',
    name: 'Private Project',
    source: 'local',
    addedAt: '2026-01-01T00:00:00Z',
    lastOpenedAt: '2026-01-02T00:00:00Z',
    ...overrides
  } as WorkstreamProject
}

function readSource(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
}

describe('M5.4 project icon catalog and persistence', () => {
  it('exposes 12 unique selectable icons and validates ids', () => {
    expect(PROJECT_ICON_IDS).toHaveLength(12)
    expect(new Set(PROJECT_ICON_IDS).size).toBe(12)
    expect(isProjectIconId('rocket')).toBe(true)
    expect(isProjectIconId('unknown')).toBe(false)
    expect(normalizeProjectIconId('terminal')).toBe('terminal')
    expect(normalizeProjectIconId('bogus')).toBe(DEFAULT_PROJECT_ICON)
  })

  it('parses, persists and reads project icon maps safely', () => {
    const stored = parseProjectIcons(
      JSON.stringify({
        PVT_project_1: 'rocket',
        '/tmp/private-project': 'bolt',
        broken: 'not-an-icon',
        '': 'star'
      })
    )
    expect(stored).toEqual({
      PVT_project_1: 'rocket',
      '/tmp/private-project': 'bolt'
    })
    expect(parseProjectIcons('not json')).toEqual({})
    expect(parseProjectIcons(null)).toEqual({})
    expect(parseProjectIcons('[]')).toEqual({})

    const updated = withProjectIcon(stored, 'PVT_project_1', 'shield')
    expect(updated.PVT_project_1).toBe('shield')
    expect(stored.PVT_project_1).toBe('rocket')
    expect(projectIconFor(updated, 'PVT_project_1')).toBe('shield')
    expect(projectIconFor(updated, '/tmp/private-project')).toBe('bolt')
    expect(projectIconFor(updated, 'missing')).toBe(DEFAULT_PROJECT_ICON)
    expect(projectIconFor(undefined, 'missing')).toBe(DEFAULT_PROJECT_ICON)
  })

  it('migrates a local project icon key when the workspace path changes', () => {
    const stored: Record<string, string> = {
      '/tmp/old': 'rocket',
      PVT_project_1: 'star'
    }
    expect(migrateProjectIconKey(stored, '/tmp/old', '/tmp/new')).toEqual({
      '/tmp/new': 'rocket',
      PVT_project_1: 'star'
    })
    expect(stored['/tmp/old']).toBe('rocket')
    expect(
      migrateProjectIconKey(
        { '/tmp/old': 'rocket', '/tmp/new': 'bolt' },
        '/tmp/old',
        '/tmp/new'
      )
    ).toEqual({ '/tmp/new': 'bolt' })
    expect(migrateProjectIconKey(stored, '/tmp/missing', '/tmp/new')).toBe(stored)
  })
})

describe('M5.4 overview configuration pills', () => {
  it('maps a GitHub project snapshot to task source, host and Worker pills', () => {
    const model = buildOverviewConfigModel({
      project: project(),
      taskSource: 'github_project',
      orchestratorHost: 'claude-code',
      profile: { provider: 'claude', model: 'claude-sonnet-4-5', reasoningEffort: 'high' }
    })
    expect(model.mode).toBe('github')
    expect(model.modeLabelKey).toBe('overview.modeGitHub')
    expect(model.orchestratorHost).toBe('Claude Code')
    expect(model.worker?.cli).toBe('Claude Code')
    expect(model.worker?.model).toBe('claude-sonnet-4-5')
    expect(model.worker?.text).toBe('Claude Code · claude-sonnet-4-5')
    expect(model.showGithub).toBe(true)
    expect(model.repoNameWithOwner).toBe('acme/rail')
    expect(model.projectUrl).toBe('https://github.com/orgs/acme/projects/8')
  })

  it('maps private workspaces without GitHub repo or board links', () => {
    const model = buildOverviewConfigModel({
      project: localWorkspaceProject(localWorkspace()),
      workspace: localWorkspace(),
      taskSource: 'native',
      orchestratorHost: null,
      profile: null
    })
    expect(model.mode).toBe('private')
    expect(model.modeLabelKey).toBe('overview.modePrivate')
    expect(model.orchestratorHost).toBeNull()
    expect(model.worker).toBeNull()
    expect(model.showGithub).toBe(false)
    expect(model.repoNameWithOwner).toBeNull()
    expect(model.projectUrl).toBeNull()
    expect(projectModeLabelKey('private')).toBe('overview.modePrivate')
  })

  it('formats orchestrator hosts and Worker profile inheritance', () => {
    expect(orchestratorHostLabel('antigravity')).toBe('Antigravity')
    expect(orchestratorHostLabel('claude-code')).toBe('Claude Code')
    expect(orchestratorHostLabel('codex')).toBe('Codex')
    expect(orchestratorHostLabel('grok-bot')).toBe('Grok Bot')
    expect(orchestratorHostLabel(null)).toBeNull()
    expect(formatWorkerProfileSummary({ provider: 'codex', model: 'inherit' })).toEqual({
      cli: 'Codex',
      model: '',
      text: 'Codex'
    })
    expect(formatWorkerProfileSummary({ provider: 'droid', model: 'gpt-5' })?.text).toBe(
      'Factory Droid · gpt-5'
    )
    expect(formatWorkerProfileSummary(null)).toBeNull()
  })

  it('resolves auto-sync state independently from icon or profile data', () => {
    expect(resolveAutoSyncState({ repo: null })).toBe('off')
    expect(resolveAutoSyncState({ repo: 'acme/rail', busy: 'checking' })).toBe('checking')
    expect(
      resolveAutoSyncState({ repo: 'acme/rail', busy: 'checking', status: { ready: true } })
    ).toBe('active')
    expect(resolveAutoSyncState({ repo: 'acme/rail', busy: 'setting_up' })).toBe('enabling')
    expect(
      resolveAutoSyncState({
        repo: 'acme/rail',
        status: { hasWorkflow: true, projectNumberMatches: false }
      })
    ).toBe('update')
    expect(resolveAutoSyncState({ repo: 'acme/rail', status: {} })).toBe('enable')
  })

  it('uses the host auto-sync preference instead of treating an enabled board as active', () => {
    expect(resolveHostAutoSyncState({ showGithub: false, enabled: true })).toBe('off')
    expect(resolveHostAutoSyncState({ showGithub: true, enabled: false })).toBe('off')
    expect(
      resolveHostAutoSyncState({ showGithub: true, enabled: true, autoSyncOnTaskUpdate: false })
    ).toBe('off')
    expect(
      resolveHostAutoSyncState({
        showGithub: true,
        enabled: true,
        autoSyncOnTaskUpdate: true,
        syncing: true
      })
    ).toBe('checking')
    expect(
      resolveHostAutoSyncState({ showGithub: true, enabled: true, autoSyncOnTaskUpdate: true })
    ).toBe('active')
  })
})

describe('M5.4 activity progress and status-filter jump', () => {
  const options: Pick<ProjectFieldOption, 'name'>[] = [
    { name: 'Todo' },
    { name: 'In Progress' },
    { name: 'In Review' },
    { name: 'Done' }
  ]

  it('renders segments from actual status proportions and omits zero-count statuses', () => {
    const entries = statusEntriesFromIssues(
      [
        issue('Todo', 'OPEN', 1),
        issue('Todo', 'OPEN', 2),
        issue('In Progress', 'OPEN', 3),
        issue('Done', 'CLOSED', 4)
      ],
      options
    )
    const progress = buildActivityProgress(entries)
    expect(progress.total).toBe(4)
    expect(progress.completed).toBe(1)
    expect(progress.completedPercent).toBe(25)
    expect(progress.segments.map((segment) => segment.label)).toEqual(['Todo', 'In Progress', 'Done'])
    expect(progress.segments.map((segment) => segment.count)).toEqual([2, 1, 1])
    expect(progress.segments.reduce((sum, segment) => sum + segment.share, 0)).toBeCloseTo(1)
    expect(progress.segments.map((segment) => segment.percent)).toEqual([50, 25, 25])
    expect(progress.segments.find((segment) => segment.label === 'In Review')).toBeUndefined()
    expect(progress.segments.find((segment) => segment.label === 'Done')?.completed).toBe(true)
  })

  it('uses Workstream board columns and returns an empty bar for zero tasks', () => {
    const board: BriefBoardLike = {
      columns: [
        { key: 'in_progress', label: 'In Progress' },
        { key: 'in_review', label: 'In Review' },
        { key: 'done', label: 'Done' }
      ],
      countsByStatus: { in_progress: 2, done: 1, todo: 1 }
    }
    const progress = buildActivityProgress(statusEntriesFromBrief(board))
    expect(progress.total).toBe(4)
    expect(progress.segments.map((segment) => segment.key)).toEqual(['todo', 'in_progress', 'done'])
    expect(progress.segments[1].color).toBe('var(--status-progress)')
    expect(buildActivityProgress(statusEntriesFromBrief(null))).toEqual({
      total: 0,
      completed: 0,
      completedPercent: 0,
      segments: []
    })
    expect(statusDisplayLabel('In Review')).toBe('In Review')
  })

  it('builds a single status filter and matches tasks after clicking a metric', () => {
    const filter = statusFilterCondition('In Progress', 'in_progress')
    expect(filter.field).toBe('status')
    expect(filter.operator).toBe('is')
    expect(filter.value).toBe('in_progress')
    expect(filter.label).toBe('In Progress')
    expect(filter.statusKey).toBe('in_progress')
    expect(filter.id).toBe('flt_status_in_progress')

    const jump = statusJumpState('Done', 'done')
    expect(jump.activeTab).toBe('tasks')
    expect(jump.filterMenuOpen).toBe(false)
    expect(jump.selectedIssueItemId).toBeNull()
    expect(jump.filters).toHaveLength(1)
    expect(jump.filters[0].statusKey).toBe('done')

    const issues = [
      issue('Todo', 'OPEN', 1),
      issue('In Progress', 'OPEN', 2),
      issue('Done', 'CLOSED', 3)
    ]
    const result = applyIssueFilters(issues, statusJumpState('In Progress', 'in_progress').filters, 'all', true)
    expect(result.matched.map((item) => item.statusName)).toEqual(['In Progress'])
  })

  it('syncs canonical Workstream status keys with desktop filter chips in both directions', () => {
    const priority = {
      id: 'flt_priority_high',
      field: 'priority' as const,
      operator: 'is' as const,
      value: 'High',
      label: 'High'
    }
    const jump = statusJumpState('Done', 'done')
    expect(workstreamStatusSelections(jump.filters)).toEqual([{ key: 'done', label: 'Done' }])
    expect(workstreamStatusSelections([statusFilterCondition('QA', 'gh:P:Q')])).toEqual([
      { key: 'gh:P:Q', label: 'QA' }
    ])

    const selected = withWorkstreamStatusFilters([priority], [
      { key: 'done', label: 'Done' },
      { key: 'gh:P:Q', label: 'QA' }
    ])
    expect(selected.filter((filter) => filter.field === 'status')).toMatchObject([
      { field: 'status', operator: 'is', value: 'done', label: 'Done', statusKey: 'done' },
      { field: 'status', operator: 'is', value: 'gh:P:Q', label: 'QA', statusKey: 'gh:P:Q' }
    ])
    expect(selected).toContainEqual(priority)
    expect(workstreamStatusSelections(selected)).toEqual([
      { key: 'done', label: 'Done' },
      { key: 'gh:P:Q', label: 'QA' }
    ])

    // Clearing from the embedded list removes only status filters; clearing a chip
    // on the desktop side narrows the controlled selection back to the remaining keys.
    const remainingStatus = withWorkstreamStatusFilters(selected, [
      { key: 'gh:P:Q', label: 'QA' }
    ])
    expect(workstreamStatusSelections(remainingStatus)).toEqual([{ key: 'gh:P:Q', label: 'QA' }])
    expect(withWorkstreamStatusFilters(remainingStatus, [])).toEqual([priority])

    const negative = withWorkstreamStatusFilters([priority], [
      { key: 'done', label: 'Done', operator: 'is_not' },
      { key: 'gh:P:Q', label: 'QA' }
    ])
    expect(negative.filter((filter) => filter.field === 'status')).toMatchObject([
      { field: 'status', operator: 'is_not', value: 'done', label: 'Done', statusKey: 'done' },
      { field: 'status', operator: 'is', value: 'gh:P:Q', label: 'QA', statusKey: 'gh:P:Q' }
    ])
    expect(workstreamStatusSelections(negative)).toEqual([
      { key: 'done', label: 'Done', operator: 'is_not' },
      { key: 'gh:P:Q', label: 'QA' }
    ])
    expect(withWorkstreamStatusFilters(negative, workstreamStatusSelections(negative))).toEqual(negative)
    expect(workstreamStatusSelections(withWorkstreamStatusFilters(negative, [
      { key: 'gh:P:Q', label: 'QA' }
    ]))).toEqual([{ key: 'gh:P:Q', label: 'QA' }])
    expect(withWorkstreamStatusFilters(negative, [])).toEqual([priority])
  })

  it('reveals completed statuses when Activity jumps from a hidden completed window', () => {
    expect(statusJumpState('Done', 'done', 'hide')).toMatchObject({ completedWindow: 'all' })
    expect(statusJumpState('Canceled', 'canceled', 'hide')).toMatchObject({ completedWindow: 'all' })
    expect(statusJumpState('已完成', 'done', 'hide')).toMatchObject({ completedWindow: 'all' })
    expect(statusJumpState('Todo', 'todo', 'hide').completedWindow).toBe('hide')
    expect(statusJumpState('Todo', 'todo', 'all').completedWindow).toBe('all')
    expect(statusJumpState('Done', 'done').completedWindow).toBeUndefined()
  })

  it('reveals a custom status segment that actually contains CLOSED tasks', () => {
    const closed = { ...issue('已完成', 'CLOSED', 7), projectId: 'P1', statusOptionId: 'OPT_DONE' }
    const progress = buildActivityProgress(
      statusEntriesFromIssues([closed], [{ id: 'OPT_DONE', name: '已完成' }])
    )
    const segment = progress.segments[0]
    expect(progress).toMatchObject({ total: 1, completed: 1, completedPercent: 100 })
    expect(segment).toMatchObject({
      label: '已完成',
      key: 'gh:P1:OPT_DONE',
      hasClosed: true,
      completed: true
    })
    const jump = statusJumpState(segment.label, segment.key, 'hide', segment.hasClosed)
    expect(jump.completedWindow).toBe('all')
    expect(applyIssueFilters([closed], jump.filters, 'hide', true).matched).toHaveLength(0)
    expect(applyIssueFilters([closed], jump.filters, 'all', true).matched).toHaveLength(1)
  })

  it.each([
    { locale: 'en' as const, doneLabel: 'Done' },
    { locale: 'zh-CN' as const, doneLabel: '已完成' }
  ])(
    'matches labelled TasksTab status clicks, switches and clears in $locale',
    ({ locale, doneLabel }) => {
      const snapshot = {
        state: { taskSource: 'native', githubProject: { enabled: false } },
        tasks: []
      } as unknown as Parameters<typeof labelledColumns>[0]
      const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
        translate(locale, key, vars)
      const columns = labelledColumns(snapshot, t)
      const doneColumn = columns.find((column) => column.key === 'done')
      const progressColumn = columns.find((column) => column.key === 'in_progress')
      expect(doneColumn?.label).toBe(doneLabel)
      expect(progressColumn?.label).toBeTruthy()

      const issues = [
        issue('Todo', 'OPEN', 1),
        issue('In Progress', 'OPEN', 2),
        issue('Done', 'CLOSED', 3)
      ]
      const clicked = withWorkstreamStatusFilters([], [
        { key: doneColumn!.key, label: doneColumn!.label }
      ])
      expect(clicked).toHaveLength(1)
      expect(clicked[0]).toMatchObject({
        value: 'done',
        label: doneLabel,
        statusKey: 'done'
      })
      expect(applyIssueFilters(issues, clicked, 'all', true).matched.map((item) => item.statusName))
        .toEqual(['Done'])

      const switched = withWorkstreamStatusFilters(clicked, [
        { key: progressColumn!.key, label: progressColumn!.label }
      ])
      expect(switched).toHaveLength(1)
      expect(switched[0]).toMatchObject({
        value: 'in_progress',
        label: progressColumn!.label,
        statusKey: 'in_progress'
      })
      expect(applyIssueFilters(issues, switched, 'all', true).matched.map((item) => item.statusName))
        .toEqual(['In Progress'])

      expect(withWorkstreamStatusFilters(switched, [])).toEqual([])
    }
  )

  it('matches duplicate custom board status labels by stable option id', () => {
    const snapshot = {
      state: {
        taskSource: 'github_project',
        githubProject: {
          enabled: true,
          projectId: 'PVT_1',
          statusColumns: [
            { id: 'OPT_QA', name: 'QA' },
            { id: 'OPT_QA2', name: 'QA' }
          ]
        }
      },
      tasks: []
    } as unknown as Parameters<typeof labelledColumns>[0]
    const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
      translate('zh-CN', key, vars)
    const columns = labelledColumns(snapshot, t)
    const duplicate = columns.find((column) => column.optionId === 'OPT_QA2')
    expect(duplicate?.label).toContain('OPT_QA2')
    const filters = withWorkstreamStatusFilters([], [
      { key: duplicate!.key, label: duplicate!.label }
    ])
    const first = { ...issue('QA', 'OPEN', 1), statusOptionId: 'OPT_QA' }
    const second = { ...issue('QA', 'OPEN', 2), statusOptionId: 'OPT_QA2' }
    expect(applyIssueFilters([first, second], filters, 'all', true).matched.map((item) => item.projectItemId))
      .toEqual([second.projectItemId])
  })

  it('keeps duplicate custom statuses separate from cached issues through Activity click filtering', () => {
    const duplicateOptions = [
      { id: 'OPT_QA', name: 'QA' },
      { id: 'OPT_QA2', name: 'QA' }
    ]
    const first = { ...issue('QA', 'OPEN', 1), statusOptionId: 'OPT_QA' }
    const second = { ...issue('QA', 'OPEN', 2), statusOptionId: 'OPT_QA2' }
    const progress = buildActivityProgress(statusEntriesFromIssues([first, second], duplicateOptions))
    expect(progress.total).toBe(2)
    expect(progress.segments).toHaveLength(2)
    expect(new Set(progress.segments.map((segment) => segment.key)).size).toBe(2)
    expect(progress.segments.map((segment) => segment.count)).toEqual([1, 1])

    for (const [segment, expected] of [
      [progress.segments[0], first],
      [progress.segments[1], second]
    ] as const) {
      const jump = statusJumpState(segment.label, segment.key)
      expect(jump.filters[0]).toMatchObject({
        field: 'status',
        operator: 'is',
        value: segment.key,
        statusKey: segment.key
      })
      expect(applyIssueFilters([first, second], jump.filters, 'all', true).matched.map((item) => item.projectItemId))
        .toEqual([expected.projectItemId])
    }
  })
})

describe('M5.4 identity, local-first properties and relocation candidates', () => {
  it('uses GitHub avatar/login in GitHub mode and OS username in private mode', () => {
    const github = resolveViewerIdentity({
      mode: 'github',
      login: 'octocat',
      avatarUrl: 'https://avatars.example/octocat',
      localUsername: 'host-user'
    })
    expect(github.kind).toBe('github')
    expect(github.display).toBe('@octocat')
    expect(github.isLocal).toBe(false)

    const local = resolveViewerIdentity({
      mode: 'private',
      localUsername: 'host-user',
      platform: 'darwin'
    })
    expect(local.kind).toBe('local')
    expect(local.isLocal).toBe(true)
    expect(local.username).toBe('host-user')
    expect(local.display).toBe('host-user')
    expect(local.display).not.toBe('local-admin')
    expect(local.platform).toBe('darwin')
    expect(resolveViewerIdentity({ mode: 'private', localUsername: '  ' }).display).toBe('')
  })

  it('models local-first properties for GitHub and private workspaces', () => {
    const patchedProject = project({
      accountLogin: 'octocat',
      defaultRepoNameWithOwner: 'acme/rail',
      url: 'https://github.com/orgs/acme/projects/8'
    })
    const github = buildProjectPropertiesModel({
      project: patchedProject,
      taskSource: 'github_project',
      login: 'octocat',
      avatarUrl: 'https://avatars.example/octocat',
      localPath: '/Users/dev/rail'
    })
    expect(github.mode).toBe('github')
    expect(github.taskSourceKey).toBe('overview.modeGitHub')
    expect(github.lead.kind).toBe('github')
    expect(github.showRepo).toBe(true)
    expect(github.repoNameWithOwner).toBe('acme/rail')
    expect(github.githubUrl).toBe('https://github.com/orgs/acme/projects/8')
    expect(github.localPath).toBe('/Users/dev/rail')
    expect(github.canOpenDir).toBe(true)
    expect(github.canRelocate).toBe(true)

    const workspace = localWorkspace()
    const privateModel = buildProjectPropertiesModel({
      project: localWorkspaceProject(workspace),
      workspace,
      taskSource: 'native',
      localUsername: 'host-user',
      platform: 'darwin'
    })
    expect(privateModel.mode).toBe('private')
    expect(privateModel.taskSourceKey).toBe('overview.modePrivate')
    expect(privateModel.lead.kind).toBe('local')
    expect(privateModel.lead.username).toBe('host-user')
    expect(privateModel.showRepo).toBe(false)
    expect(privateModel.repoNameWithOwner).toBeNull()
    expect(privateModel.githubUrl).toBeNull()
    expect(privateModel.localPath).toBe('/tmp/private-project')
    expect(privateModel.canOpenDir).toBe(true)
    expect(privateModel.canRelocate).toBe(true)
  })

  it('derives host GitHub board URLs and prefers cached project URLs', () => {
    const workspace = localWorkspace({
      workspaceRoot: '/tmp/host-project',
      name: 'Host Project',
      hostBoard: {
        id: 'PVT_host',
        number: 4,
        repo: 'org/demo',
        owner: 'org',
        accountLogin: 'octocat'
      }
    })
    const derivedUrl = 'https://github.com/orgs/org/projects/4'
    const local = localWorkspaceProject(workspace)
    expect(local.url).toBe(derivedUrl)
    expect(local.number).toBe(4)
    expect(local.accountLogin).toBe('octocat')
    expect(
      buildOverviewConfigModel({
        project: local,
        workspace,
        taskSource: 'github_project'
      }).projectUrl
    ).toBe(derivedUrl)
    expect(
      buildProjectPropertiesModel({
        project: local,
        workspace,
        taskSource: 'github_project'
      }).githubUrl
    ).toBe(derivedUrl)

    const cached = project({
      id: 'PVT_host',
      number: 4,
      url: 'https://github.com/users/octocat/projects/4',
      defaultRepoNameWithOwner: 'org/demo',
      accountLogin: 'octocat'
    })
    expect(localWorkspaceProject(workspace, [cached]).url).toBe(cached.url)
    const matchedWorkspace = localWorkspace({
      workspaceRoot: '/tmp/matched-host-project',
      name: 'Matched Host',
      hostBoard: {
        id: 'PVT_host',
        number: 4,
        repo: 'org/demo',
        owner: 'org'
      }
    })
    expect(localWorkspaceProject(matchedWorkspace, [cached]).accountLogin).toBe('octocat')
    expect(
      buildProjectPropertiesModel({
        project: localWorkspaceProject(matchedWorkspace, [cached]),
        workspace: matchedWorkspace,
        projects: [cached],
        taskSource: 'github_project'
      }).lead
    ).toMatchObject({ login: 'octocat', display: '@octocat' })
    expect(
      buildOverviewConfigModel({
        project: localWorkspaceProject(workspace),
        workspace,
        projects: [cached],
        taskSource: 'github_project'
      }).projectUrl
    ).toBe(cached.url)
    expect(
      buildProjectPropertiesModel({
        project: localWorkspaceProject(workspace),
        workspace,
        projects: [cached],
        taskSource: 'github_project'
      }).githubUrl
    ).toBe(cached.url)

    const userWorkspace = localWorkspace({
      workspaceRoot: '/tmp/user-project',
      name: 'User Project',
      hostBoard: {
        id: '',
        number: 9,
        repo: 'octocat/demo',
        owner: 'octocat',
        accountLogin: 'octocat'
      }
    })
    expect(localWorkspaceProject(userWorkspace).url).toBe(
      'https://github.com/users/octocat/projects/9'
    )
    expect(localWorkspaceProject(userWorkspace).number).toBe(9)
  })

  it('resolves a known personal host account without a cached board mapping', () => {
    const workspace = localWorkspace({
      workspaceRoot: '/tmp/personal-host',
      name: 'Personal Host',
      hostBoard: { id: '', number: 8, repo: 'alice/demo', owner: 'alice' }
    })
    const knownAccounts = [{ login: 'alice', enabled: true }]
    const local = localWorkspaceProject(workspace, [], knownAccounts)
    expect(local.accountLogin).toBe('alice')
    expect(local.url).toBe('https://github.com/users/alice/projects/8')

    const staleProject = {
      ...local,
      accountLogin: '',
      url: 'https://github.com/orgs/alice/projects/8'
    }
    expect(
      buildOverviewConfigModel({
        project: staleProject,
        workspace,
        projects: [],
        knownAccounts,
        taskSource: 'github_project'
      }).projectUrl
    ).toBe('https://github.com/users/alice/projects/8')
    const properties = buildProjectPropertiesModel({
      project: staleProject,
      workspace,
      projects: [],
      knownAccounts,
      taskSource: 'github_project',
      localUsername: 'host-user'
    })
    expect(properties.lead).toMatchObject({
      kind: 'github',
      login: 'alice',
      display: '@alice'
    })
    expect(properties.githubUrl).toBe('https://github.com/users/alice/projects/8')
  })

  it('uses the selected workspace root ahead of a shared repository binding', () => {
    const workspace = localWorkspace({
      workspaceRoot: '/tmp/workspace-b',
      name: 'Workspace B'
    })
    const model = buildProjectPropertiesModel({
      project: localWorkspaceProject(workspace),
      workspace,
      taskSource: 'native',
      localUsername: 'host-user',
      localPath: '/tmp/workspace-a'
    })
    expect(model.localPath).toBe('/tmp/workspace-b')
    expect(model.canOpenDir).toBe(true)
  })

  it('prioritizes scanned candidates and excludes the current directory', () => {
    const candidates = buildRelocationCandidates({
      currentPath: '/Users/dev/rail',
      candidates: ['/Users/dev/rail-old', '/Users/dev/rail', '/Users/dev/rail-old'],
      scanned: ['/Users/dev/rail-new', '/Users/dev/rail-old', 'relative/path']
    })
    expect(candidates).toEqual(['/Users/dev/rail-old', '/Users/dev/rail-new'])
    expect(buildRelocationCandidates({ currentPath: '/a', candidates: [], scanned: [] })).toEqual([])

    const recoveries = [
      { path: '/missing/other', repo: 'other/repo', name: 'Demo', candidates: ['/scan/other'] },
      {
        path: '/old/rail',
        repo: 'Acme/Rail',
        name: 'Demo',
        board: { id: 'P1', number: 1, owner: 'acme', repo: 'Acme/Rail' },
        candidates: ['/scan/rail-1']
      },
      {
        path: '/old/rail-board-2',
        repo: 'acme/rail',
        name: 'Demo',
        board: { id: 'P2', number: 2, owner: 'acme', repo: 'acme/rail' },
        candidates: ['/scan/rail-board-2']
      },
      { path: '/old/private', name: 'Private', candidates: ['/scan/private'] }
    ]
    expect(recoveryCandidatesFor(recoveries, { repo: 'acme/rail' })).toEqual([
      '/scan/rail-1',
      '/scan/rail-board-2'
    ])
    expect(
      recoveryCandidatesFor(recoveries, {
        repo: 'acme/rail',
        path: '/missing/other',
        title: 'Demo',
        board: { id: 'P1', number: 1, owner: 'acme', repo: 'acme/rail' }
      })
    ).toEqual(['/scan/rail-1'])
    expect(
      recoveryCandidatesFor(recoveries, {
        repo: 'acme/rail',
        title: 'Demo',
        board: { id: 'P1', number: 1, owner: 'acme', repo: 'acme/rail' }
      })
    ).not.toContain('/scan/rail-board-2')
    expect(recoveryCandidatesFor(recoveries, { path: '/old/private' })).toEqual(['/scan/private'])
    expect(recoveryCandidatesFor(recoveries, { title: 'Private' })).toEqual(['/scan/private'])
    // Same-title repositories never leak candidates through path/title fallbacks.
    expect(recoveryCandidatesFor(recoveries, { title: 'Demo' })).toEqual([])
    expect(
      recoveryCandidatesFor(recoveries, {
        repo: 'example/unrelated',
        title: 'Demo',
        path: '/missing/other',
        board: { id: 'P1', number: 1, owner: 'acme', repo: 'example/unrelated' }
      })
    ).toEqual([])
    expect(boardIdentityMatches(
      { id: 'P1', number: 1, owner: 'acme', repo: 'acme/rail' },
      { id: 'P1', number: 1, owner: 'ACME', repo: 'Acme/Rail' }
    )).toBe(true)
    expect(boardIdentityMatches(
      { id: 'P1', number: 1, owner: 'acme', repo: 'acme/rail' },
      { id: 'P2', number: 2, owner: 'acme', repo: 'acme/rail' }
    )).toBe(false)
  })
})

describe('M5.4 view source invariants', () => {
  it('exposes OS username from the main process without hardcoding local-admin', () => {
    const main = readSource('../src/main/index.ts')
    expect(main).toContain('userInfo().username')
    expect(main).toContain("rail:get-os-username")
    expect(main).toContain("rail:get-project-icons")
    expect(main).toContain("rail:set-project-icon")
    expect(main).toContain("rail:scan-local-candidates")
    expect(main).toContain("rail:open-local-directory")
    expect(main).toContain("rail:relocate-workspace")
    expect(main).toContain('migrateStoredProjectIcon(db, oldPath, root)')
    expect(main).toContain('validation.remoteMatches === false')
    expect(main).not.toContain('local-admin')
    const preload = readSource('../src/preload/index.ts')
    expect(preload).toContain('getOsUsername')
    expect(preload).toContain('getProjectIcons')
    expect(preload).toContain('setProjectIcon')
    expect(preload).toContain('scanLocalCandidates')
    expect(preload).toContain('openLocalDirectory')
    expect(preload).toContain("rail:relocate-workspace")
    const store = readSource('../src/renderer/src/store/useRailStore.ts')
    expect(store).toContain('migrateProjectIconKey(icons, oldPath, res.root)')
    expect(store).toContain('await get().loadProjectIcons()')
  })

  it('passes external status filtering into embedded TasksTab with bidirectional updates', () => {
    const views = readSource('../src/renderer/src/components/WorkstreamViews.tsx')
    expect(views).toContain('workstreamStatusSelections(filters)')
    expect(views).toContain('controlledStatusKeys={controlledStatusKeys}')
    expect(views).toContain('controlledExcludedStatusKeys={controlledExcludedStatusKeys}')
    expect(views).toContain('onControlledStatusesChange')
    expect(views).toContain('setWorkstreamStatusFilters')
    const uiApp = readSource('../../../packages/ui/App.tsx')
    expect(uiApp).toContain('controlledStatusKeys')
    expect(uiApp).toContain('controlledExcludedStatusKeys')
    expect(uiApp).toContain('onControlledStatusesChange')
    const tasks = readSource('../../../packages/ui/components/TasksTab.tsx')
    expect(tasks).toContain('controlledStatusKeys')
    expect(tasks).toContain('controlledExcludedStatusKeys')
    expect(tasks).toContain('onControlledStatusesChange')
    expect(tasks).toContain('buildTaskStatusSelection')
    expect(tasks).toContain('toggleTaskStatusFilter')
    expect(tasks).toContain('emitStatuses([], [])')
  })

  it('keeps the sticky task group header opaque and above rows', () => {
    const source = readSource('../src/renderer/src/components/IssueListView.tsx')
    expect(source).toContain('sticky top-0 z-20')
    expect(source).toContain('bg-[var(--bg-group)] border-b')
    expect(source).not.toContain('bg-[var(--bg-group)]/95')
    expect(source).not.toContain('backdrop-blur-xs')
  })

  it('removes obsolete overview pills and activity composer controls', () => {
    const overview = readSource('../src/renderer/src/components/ProjectOverview.tsx')
    expect(overview).toContain('ProjectIconPicker')
    expect(overview).toContain('buildOverviewConfigModel')
    expect(overview).toContain('t(config.modeLabelKey)')
    expect(overview).toContain('overview.workerLabel')
    expect(overview).toContain('subscribeProjectData')
    expect(overview).toContain('loadProjectOverviewData')
    expect(overview).toContain('localRevision')
    expect(overview).not.toContain('overview.writeUpdate')
    expect(overview).not.toContain('common.noPriority')
    expect(overview).not.toContain('PriorityBadge')

    const activity = readSource('../src/renderer/src/components/ProjectActivity.tsx')
    expect(activity).toContain('activity.workDistribution')
    expect(activity).toContain('jumpToStatusFilter')
    expect(activity).toContain('segment.hasClosed === true')
    expect(activity).toContain('subscribeProjectData')
    expect(activity).toContain('loadProjectActivityData')
    expect(activity).toContain('localRevision')
    expect(activity).toContain('AccountAvatar')
    expect(activity).toContain('PlatformIcon')
    expect(activity).not.toContain('!isGithubView && recentNativeTasks')
    expect(activity).not.toContain('activity.postUpdate')
    expect(activity).not.toContain('activity.onTrack')
    expect(activity).not.toContain('activity.atRisk')
    expect(activity).not.toContain('activity.offTrack')
    expect(activity).not.toContain('addProjectUpdate')
  })

  it('sanitizes failed repository binding responses and keeps relaxed validation low-level', () => {
    const main = readSource('../src/main/index.ts')
    expect(main).toContain('repoRoot: null')
    expect(main).toMatch(/rail:set-repo-local-path[\s\S]*valid: false[\s\S]*repoRoot: null/)
    const store = readSource('../src/renderer/src/store/useRailStore.ts')
    expect(store).toMatch(/pickAndBindLocalRepo[\s\S]*repoRoot: null/)
    const dispatch = readSource('../src/main/worktree-dispatch.ts')
    expect(dispatch).toContain('remoteMatches')
    const properties = readSource('../src/renderer/src/components/ProjectPropertiesPanel.tsx')
    expect(properties).toContain('if (!picked.validation?.valid || picked.validation.remoteMatches === false)')
    expect(properties).toContain('picked.validation.repoRoot ?? picked.path')
  })

  it('renders local-first property controls and relocation entry', () => {
    const properties = readSource('../src/renderer/src/components/ProjectPropertiesPanel.tsx')
    expect(properties).toContain('properties.taskSource')
    expect(properties).toContain('properties.openDir')
    expect(properties).toContain('properties.relocateDir')
    expect(properties).toContain('scanLocalCandidates')
    expect(properties).toContain('pickManualDirectory')
    expect(properties).toContain('relocateWorkspace')
    expect(properties).toContain('boardId: expectedBoard?.id')
    expect(properties).not.toContain('workstream.repair')
    expect(properties).toContain('remoteMatches === false')
    expect(properties).toContain('AccountAvatar')
    expect(properties).toContain('PlatformIcon')
    expect(properties).not.toContain('common.noPriority')
    expect(properties).not.toContain('properties.priority')
    expect(properties).not.toContain('PriorityBadge')

    const sidebar = readSource('../src/renderer/src/components/Sidebar.tsx')
    const header = readSource('../src/renderer/src/components/ProjectHeader.tsx')
    expect(sidebar).toContain('ProjectIcon')
    expect(header).toContain('ProjectIcon')
  })

  it('upgrades the global type baseline without thin weights', () => {
    const css = readSource('../src/renderer/src/index.css')
    expect(css).toMatch(/html,\s*body,\s*#root[\s\S]*?font-weight:\s*500/)
    expect(css).toContain('font-weight: 500')
    expect(css).not.toMatch(/font-weight:\s*(300|400)\b/)
    expect(css).toContain('::placeholder')
  })
})
