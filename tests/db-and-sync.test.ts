import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { parseGhAuthStatus } from '../src/main/gh-auth'
import { buildIssueTreeForProject, extractAmpLinks } from '../src/shared/helpers'
import type { RailIssue } from '../src/shared/types'

describe('RailDatabase & Helpers', () => {
  let tmpDir: string
  let dbPath: string
  let db: RailDatabase

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'rail-test-'))
    dbPath = join(tmpDir, 'rail.db')
    db = new RailDatabase(dbPath)
    await db.init()
  })

  afterEach(() => {
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('persists accounts, projects, fields, and issues to SQLite across reload', async () => {
    db.upsertAccount({
      login: 'alice',
      nodeId: 'U_1',
      avatarUrl: 'https://example.com/a.png',
      source: 'gh',
      enabled: true
    })
    db.setAccountTemplateProject('alice', 'PVT_1')
    db.setSetting('theme', 'light')
    db.setSetting('fontSize', 'lg')
    db.toggleFavoriteProject('PVT_1')

    db.replaceAccountProjects('alice', [
      {
        id: 'PVT_1',
        number: 1,
        title: 'acme-app',
        shortDescription: 'Reading companion',
        url: 'https://github.com/users/alice/projects/1',
        closed: false,
        statusFieldId: 'FLD_STATUS',
        priorityFieldId: 'FLD_PRIORITY',
        updatedAt: '2026-12-03T00:00:00Z',
        fields: [
          {
            id: 'FLD_STATUS',
            projectId: 'PVT_1',
            name: 'Status',
            dataType: 'SINGLE_SELECT',
            options: [
              { id: 'opt_todo', name: 'Todo' },
              { id: 'opt_done', name: 'Done' }
            ]
          }
        ]
      }
    ])

    const sampleIssue: RailIssue = {
      projectItemId: 'PVTI_1',
      issueId: 'I_1',
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'alice/acme-app',
      number: 12,
      title: 'Parent Epic',
      body: 'Linked: https://ampcode.com/threads/T-abc123',
      url: 'https://github.com/alice/acme-app/issues/12',
      state: 'OPEN',
      stateReason: null,
      statusOptionId: 'opt_todo',
      statusName: 'Todo',
      priorityOptionId: null,
      priorityName: 'P1',
      parentIssueId: null,
      subIssuesTotal: 1,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      updatedAt: '2026-12-03T00:00:00Z',
      pendingSync: false
    }

    db.replaceProjectIssues('PVT_1', [sampleIssue])
    db.flush()
    db.close()

    const reloaded = new RailDatabase(dbPath)
    await reloaded.init()
    const snap = reloaded.getSnapshot(false)
    reloaded.close()

    expect(snap.accounts).toHaveLength(1)
    expect(snap.accounts[0].templateProjectId).toBe('PVT_1')
    expect(snap.settings.theme).toBe('light')
    expect(snap.settings.fontSize).toBe('lg')
    expect(snap.settings.favoriteProjectIds).toEqual(['PVT_1'])
    expect(snap.projects).toHaveLength(1)
    expect(snap.projects[0].defaultRepoNameWithOwner).toBe('alice/acme-app')
    expect(snap.issues).toHaveLength(1)
    expect(snap.issues[0].title).toBe('Parent Epic')
  })

  it('tracks optimistic status updates and outbox queue', () => {
    const issue: RailIssue = {
      projectItemId: 'PVTI_2',
      issueId: 'I_2',
      projectId: 'PVT_1',
      accountLogin: 'bob',
      repoId: 'R_2',
      repoNameWithOwner: 'bob/agent-core',
      number: 5,
      title: 'Verify workflow',
      body: '',
      url: 'https://github.com/bob/agent-core/issues/5',
      state: 'OPEN',
      stateReason: null,
      statusOptionId: 'opt_todo',
      statusName: 'Todo',
      priorityOptionId: null,
      priorityName: null,
      parentIssueId: null,
      subIssuesTotal: 0,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      updatedAt: '2026-12-03T00:00:00Z',
      pendingSync: false
    }

    db.replaceProjectIssues('PVT_1', [issue])
    db.optimisticUpdateIssueStatus('PVTI_2', 'opt_done', 'Done', 'CLOSED', 'COMPLETED')
    db.enqueueOutbox('bob', 'update_status', { projectItemId: 'PVTI_2' })

    const issues = db.listIssues()
    expect(issues[0].statusName).toBe('Done')
    expect(issues[0].state).toBe('CLOSED')
    expect(issues[0].pendingSync).toBe(true)
    expect(db.countOutbox()).toBe(1)
  })

  it('builds parent-child issue tree and extracts Amp thread links', () => {
    const parent: RailIssue = {
      projectItemId: 'PVTI_P',
      issueId: 'I_P',
      projectId: 'PVT_1',
      accountLogin: 'bob',
      repoId: 'R_2',
      repoNameWithOwner: 'bob/agent-core',
      number: 1,
      title: 'P0 Tasks',
      body: 'See https://ampcode.com/threads/T-111 and https://ampcode.com/spaces/S-222',
      url: '',
      state: 'OPEN',
      stateReason: null,
      statusOptionId: null,
      statusName: 'In Progress',
      priorityOptionId: null,
      priorityName: 'P0',
      parentIssueId: null,
      subIssuesTotal: 2,
      subIssuesCompleted: 1,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      updatedAt: '2026-12-03T00:00:00Z',
      pendingSync: false
    }

    const child1: RailIssue = {
      ...parent,
      projectItemId: 'PVTI_C1',
      issueId: 'I_C1',
      number: 2,
      title: 'Child Done',
      body: '',
      state: 'CLOSED',
      statusName: 'Done',
      parentIssueId: 'I_P',
      subIssuesTotal: 0,
      subIssuesCompleted: 0
    }

    const child2: RailIssue = {
      ...parent,
      projectItemId: 'PVTI_C2',
      issueId: 'I_C2',
      number: 3,
      title: 'Child Open',
      body: '',
      state: 'OPEN',
      statusName: 'Todo',
      parentIssueId: 'I_P',
      subIssuesTotal: 0,
      subIssuesCompleted: 0
    }

    const tree = buildIssueTreeForProject([parent, child2, child1])
    expect(tree.topLevel).toHaveLength(1)
    expect(tree.topLevel[0].children.map((c) => c.number)).toEqual([2, 3])
    expect(tree.topLevel[0].progressCompleted).toBe(1)
    expect(tree.topLevel[0].progressTotal).toBe(2)

    expect(extractAmpLinks(parent.body)).toEqual([
      'https://ampcode.com/threads/T-111',
      'https://ampcode.com/spaces/S-222'
    ])
  })

  it('parses multiple accounts from gh auth status output', () => {
    const sample = `
github.com
  ✓ Logged in to github.com account alice (keyring)
  - Active account: true
  - Token: token_placeholder_a

  ✓ Logged in to github.com account bob (keyring)
  - Active account: false
  - Token: token_placeholder_b
`
    expect(parseGhAuthStatus(sample)).toEqual([
      { login: 'alice', active: true },
      { login: 'bob', active: false }
    ])
  })

  it('persists repo local paths, issue worktrees, and dispatch settings across reload', async () => {
    db.setRepoLocalPath('Acme/App', '/tmp/acme-app')
    db.setSetting('preferredAgentCli', 'hermes')
    db.setSetting('preferredTerminal', 'warp')
    expect(db.getAppSettings().autoCleanupWorktrees).toBe(true)
    db.setSetting('autoCleanupWorktrees', 'false')
    db.upsertIssueWorktree({
      repoNameWithOwner: 'Acme/App',
      issueNumber: 16,
      issueId: 'I_16',
      localRepoPath: '/tmp/acme-app',
      worktreePath: '/tmp/.rail/worktrees/acme--app/issue-16',
      branchName: 'rail/issue-16',
      agentCli: 'hermes',
      terminalApp: 'warp',
      createdAt: '2026-12-08T00:00:00Z',
      lastDispatchedAt: '2026-12-08T00:01:00Z'
    })
    db.flush()
    db.close()

    const reloaded = new RailDatabase(dbPath)
    await reloaded.init()
    const snap = reloaded.getSnapshot(false)
    expect(snap.repoLocalPaths).toEqual({ 'acme/app': '/tmp/acme-app' })
    expect(snap.settings.preferredAgentCli).toBe('hermes')
    expect(snap.settings.preferredTerminal).toBe('warp')
    expect(snap.settings.autoCleanupWorktrees).toBe(false)
    expect(snap.worktrees).toHaveLength(1)
    expect(snap.worktrees[0].branchName).toBe('rail/issue-16')

    reloaded.removeIssueWorktree('acme/app', 16)
    reloaded.setRepoLocalPath('acme/app', null)
    expect(reloaded.listIssueWorktrees()).toEqual([])
    expect(reloaded.listRepoLocalPaths()).toEqual({})
    reloaded.close()
  })
})
