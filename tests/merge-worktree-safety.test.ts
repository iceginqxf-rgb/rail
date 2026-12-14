import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { mergePullRequestAndCleanup, RailSyncEngine } from '../src/main/sync-engine'
import { dispatchIssueToAgent } from '../src/main/worktree-dispatch'
import type { MergePullRequestInput, RailIssue } from '../src/shared/types'

const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)
const MERGED_AT = '2026-12-09T12:00:00Z'
const REPO = 'alice/sample'
const mergeInput: MergePullRequestInput = {
  accountLogin: 'alice',
  pullRequestId: 'PR_1',
  issueId: 'I_1',
  mergeMethod: 'SQUASH',
  expectedHeadOid: HEAD_A
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

describe('Rail merge IPC service', () => {
  let root: string
  let homeDir: string
  let repo: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let worktreePath: string
  let calls: Array<{ query: string; variables: Record<string, unknown> }>
  let remoteHead: string
  let mutationConfirmed: boolean
  let baseRefName: string
  let closure: 'pr' | 'open' | 'manual' | 'none'
  let readbackAvailable: boolean

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'rail-merge-test-'))
    repo = join(root, 'repo')
    homeDir = join(root, 'home')
    mkdirSync(repo)
    mkdirSync(homeDir)
    git(root, 'init', '--bare', '-b', 'main', 'remote.git')
    git(repo, 'init', '-b', 'main')
    git(repo, 'config', 'user.name', 'Rail Test')
    git(repo, 'config', 'user.email', 'rail@example.test')
    git(repo, 'remote', 'add', 'origin', join(root, 'remote.git'))
    git(repo, 'commit', '--allow-empty', '-m', 'Initial')
    git(repo, 'push', 'origin', 'main')
    git(repo, 'remote', 'set-head', 'origin', 'main')

    db = new RailDatabase(join(root, 'rail.db'))
    await db.init()
    db.upsertAccount({ login: 'alice', source: 'pat', patToken: 'test-token', enabled: true })
    db.setRepoLocalPath(REPO, repo)
    db.replaceAccountProjects('alice', [{
      id: 'PVT_1',
      number: 1,
      title: 'Rail Test',
      shortDescription: '',
      url: 'https://github.com/users/alice/projects/1',
      closed: false,
      statusFieldId: 'STATUS',
      priorityFieldId: null,
      updatedAt: MERGED_AT,
      fields: [{
        id: 'STATUS',
        projectId: 'PVT_1',
        name: 'Status',
        dataType: 'SINGLE_SELECT',
        options: [{ id: 'DONE', name: 'Done', color: 'GREEN', description: '' }]
      }]
    }])
    const issue: RailIssue = {
      projectItemId: 'ITEM_1',
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: REPO,
      issueId: 'I_1',
      number: 1,
      title: 'Task',
      body: '',
      url: 'https://github.com/alice/sample/issues/1',
      state: 'OPEN',
      stateReason: null,
      statusOptionId: null,
      statusName: 'In Review',
      priorityOptionId: null,
      priorityName: null,
      parentIssueId: null,
      subIssuesTotal: 0,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      updatedAt: MERGED_AT,
      pendingSync: false
    }
    db.replaceProjectIssues('PVT_1', [issue])
    const dispatched = dispatchIssueToAgent(db, {
      repoNameWithOwner: REPO,
      issueId: issue.issueId,
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueUrl: issue.url,
      agentCli: 'claude',
      terminalApp: 'terminal',
      prompt: 'Test the merge'
    }, { homeDir, fetchOrigin: false, skipLaunch: true, copyToClipboard: () => {} })
    worktreePath = dispatched.worktree.worktreePath
    writeFileSync(join(worktreePath, 'feature.txt'), 'Test change\n')
    git(worktreePath, 'add', 'feature.txt')
    git(worktreePath, 'commit', '-m', 'Feature')
    git(repo, 'merge', '--no-ff', dispatched.worktree.branchName)
    git(repo, 'push', 'origin', 'main')

    calls = []
    remoteHead = HEAD_A
    mutationConfirmed = true
    baseRefName = 'main'
    closure = 'pr'
    readbackAvailable = true
    engine = new RailSyncEngine(db, () => 'light')
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as typeof calls[number]
      calls.push(request)
      const { query, variables } = request
      const receipt = {
        id: 'PR_1',
        state: mutationConfirmed ? 'MERGED' : 'OPEN',
        merged: mutationConfirmed,
        mergedAt: mutationConfirmed ? MERGED_AT : null,
        headRefOid: remoteHead
      }
      if (query.includes('mergePullRequest(input:')) {
        expect(query).toContain('expectedHeadOid: $expectedHeadOid')
        if (variables.expectedHeadOid !== remoteHead) {
          return Response.json({ errors: [{ message: 'Head OID does not match' }] })
        }
        return Response.json({ data: { mergePullRequest: { pullRequest: receipt } } })
      }
      if (query.includes('timelineItems(last: 1, itemTypes: [CLOSED_EVENT])')) {
        if (!readbackAvailable) return Response.json({ errors: [{ message: 'Readback unavailable' }] })
        return Response.json({ data: { node: {
          ...receipt,
          baseRefName,
          repository: { id: 'R_1', defaultBranchRef: { name: 'main' } },
          closingIssuesReferences: { nodes: closure === 'none' ? [] : [{
            id: 'I_1',
            state: closure === 'open' ? 'OPEN' : 'CLOSED',
            closedAt: closure === 'open' ? null : MERGED_AT,
            timelineItems: { nodes: [{
              createdAt: MERGED_AT,
              closer: closure === 'manual' ? { id: 'PR_OTHER' } : { id: 'PR_1' }
            }] }
          }] }
        } } })
      }
      if (query.includes('pullRequests(first: 30')) {
        return Response.json({ data: { repository: { pullRequests: { nodes: [{
          ...receipt,
          number: 1,
          title: 'Feature',
          url: 'https://github.com/alice/sample/pull/1',
          state: remoteHead === HEAD_B ? 'OPEN' : receipt.state,
          createdAt: MERGED_AT,
          updatedAt: MERGED_AT
        }] } } } })
      }
      if (query.includes('updateProjectV2ItemFieldValue')) {
        return Response.json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ITEM_1' } } } })
      }
      if (query.includes('node(id: $issueId)')) {
        return Response.json({ data: { node: { timelineItems: { nodes: [] } } } })
      }
      throw new Error('Unexpected GitHub request in merge test')
    }))
  })

  afterEach(async () => {
    await engine.flushOutbox()
    db.close()
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  function run(input = mergeInput) {
    return mergePullRequestAndCleanup(engine, db, input, homeDir)
  }

  function expectCardAndWorktreeRetained() {
    expect(db.listIssues()[0]).toMatchObject({ statusName: 'In Review', state: 'OPEN' })
    expect(existsSync(worktreePath)).toBe(true)
    expect(db.getIssueWorktree(REPO, 1)).toBeTruthy()
    expect(calls.some(({ query }) => query.includes('updateProjectV2ItemFieldValue'))).toBe(false)
  }

  it('submits reviewed head A and refreshes to B after GitHub rejects it', async () => {
    remoteHead = HEAD_B
    await expect(run()).rejects.toThrow('Head OID does not match')
    expect(calls.filter(({ query }) => query.includes('mergePullRequest(input:')).map(
      ({ variables }) => variables.expectedHeadOid
    )).toEqual([HEAD_A])
    expect(db.listPullRequests()[0]).toMatchObject({ state: 'OPEN', headRefOid: HEAD_B })
    expectCardAndWorktreeRetained()
  })

  it('fails before contacting GitHub if the UI has no reviewed head', async () => {
    await expect(run({ ...mergeInput, expectedHeadOid: '' })).rejects.toThrow('commit before merging')
    expect(calls).toEqual([])
    expectCardAndWorktreeRetained()
  })

  it('refreshes when the server cannot confirm the merge', async () => {
    mutationConfirmed = false
    await expect(run()).rejects.toThrow('not confirmed')
    expect(calls.some(({ query }) => query.includes('pullRequests(first: 30'))).toBe(true)
    expectCardAndWorktreeRetained()
  })

  it.each([
    ['Ref-only PR', 'main', 'none', true],
    ['stacked PR', 'feature-base', 'pr', true],
    ['open linked issue', 'main', 'open', true],
    ['issue closed by another PR', 'main', 'manual', true],
    ['unavailable closure readback', 'main', 'pr', false]
  ] as const)('keeps the card and worktree for %s', async (_case, base, closing, available) => {
    baseRefName = base
    closure = closing
    readbackAvailable = available
    expect((await run()).cleanedNumbers).toEqual([])
    expectCardAndWorktreeRetained()
  })

  it.each([true, false])('advances a confirmed closure with auto cleanup set to %s', async (enabled) => {
    db.setSetting('autoCleanupWorktrees', String(enabled))
    expect((await run()).cleanedNumbers).toEqual(enabled ? [1] : [])
    expect(db.listIssues()[0]).toMatchObject({ statusName: 'Done', state: 'CLOSED' })
    expect(existsSync(worktreePath)).toBe(!enabled)
    expect(git(repo, 'branch', '--list', 'rail/issue-1')).toContain('rail/issue-1')
    expect(calls.some(({ query }) => query.includes('closeIssue(input:'))).toBe(false)
  })

  it('auto-cleans a squash-merged worktree when confirmed expectedHeadOid matches local HEAD', async () => {
    db.setSetting('autoCleanupWorktrees', 'true')
    const localHead = git(worktreePath, 'rev-parse', 'HEAD')
    remoteHead = localHead

    // Reset origin/main to a fresh squash commit so local branch HEAD is NOT an ancestor of origin/main
    git(repo, 'reset', '--hard', 'HEAD~1')
    writeFileSync(join(repo, 'feature.txt'), 'Squashed change\n')
    git(repo, 'add', 'feature.txt')
    git(repo, 'commit', '-m', 'Feature (#1)')
    git(repo, 'push', '--force', 'origin', 'main')

    expect((await run({ ...mergeInput, expectedHeadOid: localHead })).cleanedNumbers).toEqual([1])
    expect(existsSync(worktreePath)).toBe(false)
    expect(db.getIssueWorktree(REPO, 1)).toBeNull()
  })
})
