import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'
import {
  cleanupCompletedWorktrees,
  cleanupIssueWorktree,
  DEFAULT_AUTO_CLEANUP_GRACE_MS,
  detectDispatchEnvironment,
  dispatchIssueToAgent,
  ensureIssueWorktree,
  inspectWorktreeStatus,
  installAgentCli,
  validateLocalGitRepo
} from '../src/main/worktree-dispatch'
import type { RailIssue } from '../src/shared/types'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, RAIL_GH_SHIM_BYPASS: '1' }
  }).trim()
}

describe('worktree-dispatch integration', () => {
  let tmpRoot: string
  let repoDir: string
  let homeDir: string
  let db: RailDatabase

  beforeEach(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'rail-wt-test-'))
    repoDir = join(tmpRoot, 'primary-repo')
    homeDir = join(tmpRoot, 'home')
    mkdirSync(repoDir, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['config', 'user.email', 'test@example.com'])
    git(repoDir, ['config', 'user.name', 'Test User'])
    git(repoDir, ['remote', 'add', 'origin', 'https://github.com/acme/sample-repo.git'])

    writeFileSync(join(repoDir, 'README.md'), '# Sample\n', 'utf8')
    git(repoDir, ['add', 'README.md'])
    git(repoDir, ['commit', '-m', 'Initial commit'])

    db = new RailDatabase(join(tmpRoot, 'rail.db'))
    await db.init()
  })

  afterEach(() => {
    db.close()
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('validates git repositories, subdirectories, and remote matching', () => {
    const sub = join(repoDir, 'src', 'nested')
    mkdirSync(sub, { recursive: true })

    const fromSub = validateLocalGitRepo(sub, 'acme/sample-repo')
    expect(fromSub.valid).toBe(true)
    expect(fromSub.repoRoot).toContain('primary-repo')
    expect(fromSub.remoteMatches).toBe(true)
    expect(fromSub.defaultBranch).toBe('main')

    const mismatch = validateLocalGitRepo(repoDir, 'other/repo')
    expect(mismatch.valid).toBe(true)
    expect(mismatch.remoteMatches).toBe(false)

    const nonGit = validateLocalGitRepo(homeDir)
    expect(nonGit.valid).toBe(false)
  })

  it('creates an isolated worktree without touching uncommitted changes in the primary repo', () => {
    // Dirty the primary working tree intentionally
    writeFileSync(join(repoDir, 'README.md'), '# Modified locally\n', 'utf8')
    writeFileSync(join(repoDir, 'untracked-notes.txt'), 'keep me intact\n', 'utf8')

    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const created = ensureIssueWorktree({
      localRepoPath: repoDir,
      repoNameWithOwner: 'acme/sample-repo',
      issueNumber: 16,
      worktreesRoot,
      fetchOrigin: false
    })

    expect(created.reused).toBe(false)
    expect(created.branchName).toBe('rail/issue-16')
    expect(existsSync(created.worktreePath)).toBe(true)

    // Worktree starts clean from committed HEAD, primary tree stays dirty & untouched
    expect(readFileSync(join(created.worktreePath, 'README.md'), 'utf8')).toBe('# Sample\n')
    expect(existsSync(join(created.worktreePath, 'untracked-notes.txt'))).toBe(false)
    expect(readFileSync(join(repoDir, 'README.md'), 'utf8')).toBe('# Modified locally\n')
    expect(readFileSync(join(repoDir, 'untracked-notes.txt'), 'utf8')).toBe('keep me intact\n')

    // Reusing existing worktree preserves in-progress changes inside the worktree
    writeFileSync(join(created.worktreePath, 'feature.ts'), 'export const x = 1\n', 'utf8')
    const reused = ensureIssueWorktree({
      localRepoPath: repoDir,
      repoNameWithOwner: 'acme/sample-repo',
      issueNumber: 16,
      worktreesRoot,
      fetchOrigin: false
    })
    expect(reused.reused).toBe(true)
    expect(readFileSync(join(reused.worktreePath, 'feature.ts'), 'utf8')).toBe('export const x = 1\n')
  })

  it('dispatches issue, inspects status, and guards dirty worktree cleanup unless forced', () => {
    db.setRepoLocalPath('acme/sample-repo', repoDir)

    let copied = ''
    const result = dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/sample-repo',
        issueId: 'I_16',
        issueNumber: 16,
        issueTitle: 'Build dispatch',
        issueUrl: 'https://github.com/acme/sample-repo/issues/16',
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: 'Work on #16'
      },
      {
        homeDir,
        copyToClipboard: (text) => {
          copied = text
        },
        skipLaunch: true
      }
    )

    expect(result.ok).toBe(true)
    expect(result.promptCopied).toBe(true)
    expect(copied).toBe('Work on #16')
    expect(existsSync(result.launcherPath)).toBe(true)
    expect(result.worktree.exists).toBe(true)
    expect(result.worktree.dirtyCount).toBe(0)

    // Dirty the worktree
    writeFileSync(join(result.worktree.worktreePath, 'wip.txt'), 'dirty', 'utf8')
    const dirtyStatus = inspectWorktreeStatus(result.worktree)
    expect(dirtyStatus.dirtyCount).toBe(1)

    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const dispatchDir = join(homeDir, '.rail', 'dispatch')

    const refused = cleanupIssueWorktree({
      record: result.worktree,
      force: false,
      worktreesRoot,
      dispatchDir
    })
    expect(refused.removed).toBe(false)
    expect(refused.needsForce).toBe(true)
    expect(refused.dirtyCount).toBe(1)
    expect(existsSync(result.worktree.worktreePath)).toBe(true)

    const forced = cleanupIssueWorktree({
      record: result.worktree,
      force: true,
      deleteBranch: true,
      worktreesRoot,
      dispatchDir
    })
    expect(forced.removed).toBe(true)
    expect(forced.deletedBranch).toBe(true)
    expect(existsSync(result.worktree.worktreePath)).toBe(false)
    expect(existsSync(result.launcherPath)).toBe(false)
  })

  it('detects agent binaries including agy and devin in custom search dirs and includes install metadata', () => {
    const binDir = join(tmpRoot, 'mock-bin')
    mkdirSync(binDir, { recursive: true })
    const fakeHermes = join(binDir, 'hermes')
    const fakeAgy = join(binDir, 'agy')
    const fakeDevin = join(binDir, 'devin')
    writeFileSync(fakeHermes, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(fakeAgy, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(fakeDevin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const env = detectDispatchEnvironment({
      homeDir,
      platform: 'darwin',
      extraSearchDirs: [binDir],
      skipLoginShell: true
    })
    const hermes = env.agents.find((a) => a.id === 'hermes')
    expect(hermes?.installed).toBe(true)
    expect(hermes?.binaryPath).toBe(fakeHermes)

    const agy = env.agents.find((a) => a.id === 'agy')
    expect(agy?.installed).toBe(true)
    expect(agy?.binaryPath).toBe(fakeAgy)
    expect(agy?.installCommand).toContain('antigravity.google')
    expect(agy?.docsUrl).toContain('https://')

    const devin = env.agents.find((a) => a.id === 'devin')
    expect(devin?.installed).toBe(true)
    expect(devin?.binaryPath).toBe(fakeDevin)
    expect(devin?.installCommand).toContain('cli.devin.ai')
    expect(devin?.docsUrl).toContain('https://')
  })

  it('installs an Agent CLI standalone without creating worktrees or dispatching', () => {
    const res = installAgentCli(
      { agentCli: 'devin', terminalApp: 'terminal' },
      { homeDir, skipLaunch: true }
    )
    expect(res.ok).toBe(true)
    expect(res.command).toBe('curl -fsSL https://cli.devin.ai/install.sh | bash')
    expect(existsSync(res.launcherPath)).toBe(true)
    expect(statSync(res.launcherPath).mode & 0o777).toBe(0o700)
    expect(readFileSync(res.launcherPath, 'utf8')).toContain(res.command)
    expect(existsSync(join(homeDir, '.rail', 'worktrees'))).toBe(false)
  })

  it('refuses non-force removal when git worktree remove fails (e.g. locked worktree)', () => {
    db.setRepoLocalPath('acme/sample-repo', repoDir)
    const dispatchRes = dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/sample-repo',
        issueId: 'I_17',
        issueNumber: 17,
        issueTitle: 'Locked worktree test',
        issueUrl: 'https://github.com/acme/sample-repo/issues/17',
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: 'Work on #17'
      },
      { homeDir, copyToClipboard: () => {}, skipLaunch: true }
    )

    git(repoDir, ['worktree', 'lock', dispatchRes.worktree.worktreePath])

    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const dispatchDir = join(homeDir, '.rail', 'dispatch')
    const refused = cleanupIssueWorktree({
      record: dispatchRes.worktree,
      force: false,
      deleteBranch: true,
      worktreesRoot,
      dispatchDir
    })

    expect(refused.removed).toBe(false)
    expect(refused.error).toBeTruthy()
    expect(existsSync(dispatchRes.worktree.worktreePath)).toBe(true)
    expect(existsSync(dispatchRes.launcherPath)).toBe(true)
    expect(git(repoDir, ['branch', '--list', 'rail/issue-17'])).toContain('rail/issue-17')
  })

  it('refuses non-force removal when primary repo directory is missing or moved', () => {
    db.setRepoLocalPath('acme/sample-repo', repoDir)
    const dispatchRes = dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/sample-repo',
        issueId: 'I_18',
        issueNumber: 18,
        issueTitle: 'Missing primary repo test',
        issueUrl: 'https://github.com/acme/sample-repo/issues/18',
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: 'Work on #18'
      },
      { homeDir, copyToClipboard: () => {}, skipLaunch: true }
    )

    const uncommittedFile = join(dispatchRes.worktree.worktreePath, 'uncommitted-notes.txt')
    writeFileSync(uncommittedFile, 'must not lose this\n', 'utf8')
    rmSync(repoDir, { recursive: true, force: true })

    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const dispatchDir = join(homeDir, '.rail', 'dispatch')
    const refused = cleanupIssueWorktree({
      record: dispatchRes.worktree,
      force: false,
      worktreesRoot,
      dispatchDir
    })

    expect(refused.removed).toBe(false)
    expect(refused.error).toBeTruthy()
    expect(existsSync(uncommittedFile)).toBe(true)
    expect(existsSync(dispatchRes.launcherPath)).toBe(true)

    const forced = cleanupIssueWorktree({
      record: dispatchRes.worktree,
      force: true,
      worktreesRoot,
      dispatchDir
    })
    expect(forced.removed).toBe(true)
    expect(existsSync(dispatchRes.worktree.worktreePath)).toBe(false)
  })

  it('refuses non-force removal when git status fails inside corrupted worktree', () => {
    db.setRepoLocalPath('acme/sample-repo', repoDir)
    const dispatchRes = dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/sample-repo',
        issueId: 'I_19',
        issueNumber: 19,
        issueTitle: 'Corrupted gitdir test',
        issueUrl: 'https://github.com/acme/sample-repo/issues/19',
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: 'Work on #19'
      },
      { homeDir, copyToClipboard: () => {}, skipLaunch: true }
    )

    const uncommittedFile = join(dispatchRes.worktree.worktreePath, 'wip-important.txt')
    writeFileSync(uncommittedFile, 'keep me safe\n', 'utf8')
    writeFileSync(join(dispatchRes.worktree.worktreePath, '.git'), 'gitdir: /nonexistent/gitdir\n', 'utf8')

    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const dispatchDir = join(homeDir, '.rail', 'dispatch')
    const refused = cleanupIssueWorktree({
      record: dispatchRes.worktree,
      force: false,
      worktreesRoot,
      dispatchDir
    })

    expect(refused.removed).toBe(false)
    expect(refused.error).toBeTruthy()
    expect(existsSync(uncommittedFile)).toBe(true)
    expect(existsSync(dispatchRes.launcherPath)).toBe(true)
  })

  it('auto-cleans completed clean worktrees without unpushed commits while skipping open, dirty, unpushed, locked, or recent ones', () => {
    // Configure a real local bare remote so we can test pushed vs unpushed commits accurately
    const bareRemote = join(tmpRoot, 'origin.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], {
      encoding: 'utf8',
      env: { ...process.env, RAIL_GH_SHIM_BYPASS: '1' }
    })
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])

    db.upsertAccount({
      login: 'alice',
      nodeId: 'U_1',
      avatarUrl: '',
      source: 'gh'
    })
    db.replaceAccountProjects('alice', [
      {
        id: 'PVT_1',
        number: 1,
        title: 'Sample',
        shortDescription: '',
        url: 'https://github.com/users/alice/projects/1',
        closed: false,
        statusFieldId: null,
        priorityFieldId: null,
        updatedAt: '2026-12-08T00:00:00Z',
        fields: []
      }
    ])

    const makeIssue = (
      num: number,
      state: 'OPEN' | 'CLOSED',
      statusName: string
    ): RailIssue => ({
      projectItemId: `PVTI_${num}`,
      issueId: `I_${num}`,
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'acme/sample-repo',
      number: num,
      title: `Issue ${num}`,
      body: '',
      url: `https://github.com/acme/sample-repo/issues/${num}`,
      state,
      stateReason: state === 'CLOSED' ? 'COMPLETED' : null,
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
      updatedAt: '2026-12-08T00:00:00Z',
      pendingSync: false
    })

    db.replaceProjectIssues('PVT_1', [
      makeIssue(20, 'CLOSED', 'Done'), // clean -> should be removed
      makeIssue(21, 'OPEN', 'In Progress'), // open -> untouched
      makeIssue(22, 'CLOSED', 'Done'), // dirty -> skipped
      makeIssue(23, 'OPEN', 'Done'), // unpushed commit -> skipped until pushed
      makeIssue(24, 'CLOSED', 'Done') // locked -> skipped by git refusal
    ])

    db.setRepoLocalPath('acme/sample-repo', repoDir)
    const dispatch = (num: number) =>
      dispatchIssueToAgent(
        db,
        {
          repoNameWithOwner: 'acme/sample-repo',
          issueId: `I_${num}`,
          issueNumber: num,
          issueTitle: `Issue ${num}`,
          issueUrl: `https://github.com/acme/sample-repo/issues/${num}`,
          agentCli: 'claude',
          terminalApp: 'terminal',
          prompt: `Work on #${num}`
        },
        { homeDir, copyToClipboard: () => {}, skipLaunch: true }
      )

    const wt20 = dispatch(20).worktree
    const wt21 = dispatch(21).worktree
    const wt22 = dispatch(22).worktree
    const wt23 = dispatch(23).worktree
    const wt24 = dispatch(24).worktree

    // #22 has uncommitted changes
    writeFileSync(join(wt22.worktreePath, 'dirty.txt'), 'uncommitted\n', 'utf8')

    // #23 has an unpushed local commit
    writeFileSync(join(wt23.worktreePath, 'feature.txt'), 'committed\n', 'utf8')
    git(wt23.worktreePath, ['add', 'feature.txt'])
    git(wt23.worktreePath, ['commit', '-m', 'Add feature'])

    // #24 is locked by git
    git(repoDir, ['worktree', 'lock', wt24.worktreePath])

    // Grace period skips recently dispatched #20
    const graceSkipped = cleanupCompletedWorktrees(db, {
      homeDir,
      minAgeMs: DEFAULT_AUTO_CLEANUP_GRACE_MS,
      nowMs: Date.now()
    })
    expect(graceSkipped.removedCount).toBe(0)
    expect(graceSkipped.skippedReasons.find((s) => s.issueNumber === 20)?.reason).toBe(
      'recently_dispatched'
    )
    expect(existsSync(wt20.worktreePath)).toBe(true)

    // After grace period: #20 removed, #21 open untouched, #22/#23/#24 preserved
    const firstPass = cleanupCompletedWorktrees(db, {
      homeDir,
      minAgeMs: DEFAULT_AUTO_CLEANUP_GRACE_MS,
      nowMs: Date.now() + DEFAULT_AUTO_CLEANUP_GRACE_MS + 1000
    })
    expect(firstPass.removedNumbers).toEqual([20])
    expect(firstPass.skippedCount).toBe(3)
    expect(firstPass.skippedReasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issueNumber: 22, reason: 'dirty' }),
        expect.objectContaining({ issueNumber: 23, reason: 'unpushed' }),
        expect.objectContaining({ issueNumber: 24 })
      ])
    )
    expect(existsSync(wt20.worktreePath)).toBe(false)
    expect(existsSync(wt21.worktreePath)).toBe(true)
    expect(existsSync(wt22.worktreePath)).toBe(true)
    expect(existsSync(wt23.worktreePath)).toBe(true)
    expect(existsSync(wt24.worktreePath)).toBe(true)

    // Once #23 is pushed to origin, targetIssueId cleanup (Merge PR path) cleans it immediately
    git(wt23.worktreePath, ['push', '-u', 'origin', 'rail/issue-23'])
    const mergeGc = cleanupCompletedWorktrees(db, {
      homeDir,
      targetIssueId: 'I_23',
      minAgeMs: 0
    })
    expect(mergeGc.removedNumbers).toEqual([23])
    expect(existsSync(wt23.worktreePath)).toBe(false)
    expect(db.listIssueWorktrees().map((w) => w.issueNumber).sort()).toEqual([21, 22, 24])
  })
})
