import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import {
  checkWorktreeSafeForAutoCleanup,
  cleanupCompletedWorktrees,
  cleanupIssueWorktree,
  DEFAULT_AUTO_CLEANUP_GRACE_MS,
  detectDispatchEnvironment,
  dispatchIssueFromDesktop,
  dispatchIssueToAgent,
  ensureIssueWorktree,
  inspectWorktreeStatus,
  installAgentCli,
  removeRecordedIssueWorktree,
  preflightIssueWorktree,
  setRecordedWorktreeLock,
  syncWorktreeLocksForIssues,
  validateLocalGitRepo
} from '../src/main/worktree-dispatch'
import type { RailIssue, RailPullRequest } from '../src/shared/types'

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, execFileSync: vi.fn(original.execFileSync) }
})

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
        fetchOrigin: false,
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

  function dispatch(number: number) {
    db.setRepoLocalPath('acme/sample-repo', repoDir)
    return dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/sample-repo',
        issueId: `I_${number}`,
        issueNumber: number,
        issueTitle: `Issue ${number}`,
        issueUrl: `https://github.com/acme/sample-repo/issues/${number}`,
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: `Work on #${number}`
      },
      { homeDir, copyToClipboard: () => {}, skipLaunch: true, fetchOrigin: false }
    )
  }

  function requestRemoval(number: number, force = false) {
    return removeRecordedIssueWorktree(db, {
      repoNameWithOwner: 'acme/sample-repo',
      issueNumber: number,
      force,
      deleteBranch: true
    }, homeDir)
  }

  function expectPreserved(result: ReturnType<typeof dispatch>, clone = repoDir) {
    const { issueNumber, branchName, worktreePath } = result.worktree
    expect(existsSync(worktreePath)).toBe(true)
    expect(existsSync(result.launcherPath)).toBe(true)
    expect(existsSync(result.launcherPath.replace('.launch.sh', '.prompt.txt'))).toBe(true)
    expect(git(clone, ['branch', '--list', branchName])).toContain(branchName)
    expect(db.getIssueWorktree('acme/sample-repo', issueNumber)?.worktreePath).toBe(worktreePath)
  }

  it('preserves the directory, branch, launcher and database row when Git rejects removal', () => {
    const result = dispatch(17)
    for (const force of [false, true]) {
      const gitMock = vi.mocked(execFileSync)
      const run = gitMock.getMockImplementation()!
      gitMock.mockImplementation((command, args, options) => {
        if (command === 'git' && args?.[2] === 'worktree' && args[3] === 'remove') {
          throw Object.assign(new Error('Git refused removal'), { stderr: 'Git refused removal' })
        }
        return run(command, args, options)
      })
      try {
        expect(requestRemoval(17, force)).toMatchObject({ removed: false, error: 'Git refused removal' })
      } finally {
        gitMock.mockImplementation(run)
      }
      expectPreserved(result)
    }
  })

  it('preserves a native Git lock and all cleanup state when both modes are requested', () => {
    const result = dispatch(18)
    git(repoDir, ['worktree', 'lock', '--reason', 'keep this hold', result.worktree.worktreePath])
    const before = git(repoDir, ['worktree', 'list', '--porcelain'])
    for (const force of [false, true]) {
      expect(requestRemoval(18, force)).toMatchObject({ removed: false, error: expect.stringContaining('locked') })
      expectPreserved(result)
      expect(git(repoDir, ['worktree', 'list', '--porcelain'])).toBe(before)
    }
  })

  it('preserves removal state when the primary clone is moved', () => {
    const result = dispatch(19)
    const moved = join(tmpRoot, 'moved-repo')
    const file = join(result.worktree.worktreePath, 'notes.txt')
    writeFileSync(file, 'keep this')
    git(repoDir, ['worktree', 'lock', '--reason', 'keep this hold', result.worktree.worktreePath])
    const locked = git(repoDir, ['worktree', 'list', '--porcelain'])
    renameSync(repoDir, moved)
    for (const force of [false, true]) {
      expect(requestRemoval(19, force)).toMatchObject({ removed: false, error: expect.stringContaining('moved') })
      expectPreserved(result, moved)
      expect(readFileSync(file, 'utf8')).toBe('keep this')
      expect(git(moved, ['worktree', 'list', '--porcelain'])).toContain('locked keep this hold')
    }
    expect(locked).toContain('locked keep this hold')
  })

  it('preserves removal state when the linked Git metadata is corrupt', () => {
    const result = dispatch(25)
    writeFileSync(join(result.worktree.worktreePath, '.git'), 'gitdir: missing-gitdir\n')
    for (const force of [false, true]) {
      expect(requestRemoval(25, force).removed).toBe(false)
      expectPreserved(result)
    }
  })

  it('retains a clean committed worktree with no upstream and only develop', () => {
    git(repoDir, ['branch', '-m', 'develop'])
    const result = dispatch(26)
    git(result.worktree.worktreePath, ['commit', '--allow-empty', '-m', 'Local work'])
    expect(inspectWorktreeStatus(result.worktree)).toMatchObject({ dirtyCount: 0, aheadCount: null })
    expect(requestRemoval(26).removed).toBe(false)
    expect(cleanupCompletedWorktrees(db, { homeDir, targetIssueId: 'I_26' })).toMatchObject({
      removedCount: 0,
      skippedReasons: [expect.objectContaining({ reason: 'unknown_default_branch' })]
    })
    expectPreserved(result)
  })

  it('preserves removal state while a process uses a subdirectory', async () => {
    const result = dispatch(27)
    const cwd = join(result.worktree.worktreePath, 'nested')
    mkdirSync(cwd)
    const child = spawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
      cwd, stdio: ['ignore', 'pipe', 'ignore']
    })
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.stdout.once('data', () => resolve())
      })
      for (const force of [false, true]) {
        expect(requestRemoval(27, force)).toMatchObject({ removed: false, error: expect.stringContaining('process') })
        expectPreserved(result)
      }
    } finally {
      child.kill()
    }
  })

  it('blocks non-force and auto cleanup when process inspection is incomplete, while allowing force cleanup', () => {
    const bareRemote = join(tmpRoot, 'remote-occ.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { encoding: 'utf8' })
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])
    git(repoDir, ['remote', 'set-head', 'origin', 'main'])

    const result = dispatch(28)
    const commands = vi.mocked(execFileSync)
    const run = commands.getMockImplementation()!
    commands.mockImplementation((command, args, options) => {
      if (command.endsWith('lsof')) {
        expect(args).toEqual(['-nP', '-Fpn', '-d', 'cwd'])
        throw Object.assign(new Error('Process inspection incomplete'), {
          status: 1, stdout: '', stderr: 'lsof: warning: inaccessible path'
        })
      }
      return run(command, args, options)
    })
    try {
      expect(requestRemoval(28, false)).toMatchObject({
        removed: false,
        needsForce: true,
        error: 'Could not verify worktree occupancy'
      })
      expect(
        checkWorktreeSafeForAutoCleanup(result.worktree, {
          worktreesRoot: join(homeDir, '.rail', 'worktrees')
        })
      ).toEqual({ safe: false, reason: 'occupancy_unknown' })
      expectPreserved(result)

      expect(requestRemoval(28, true)).toMatchObject({ removed: true })
      expect(existsSync(result.worktree.worktreePath)).toBe(false)
      expect(db.getIssueWorktree('acme/sample-repo', 28)).toBeNull()
    } finally {
      commands.mockImplementation(run)
    }
  })

  it('auto-cleans only integrated worktrees and preserves their branches', () => {
    // Configure a real local bare remote so we can test pushed vs unpushed commits accurately
    const bareRemote = join(tmpRoot, 'origin.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], {
      encoding: 'utf8',
      env: { ...process.env, RAIL_GH_SHIM_BYPASS: '1' }
    })
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])
    git(repoDir, ['remote', 'set-head', 'origin', 'main'])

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
        { homeDir, copyToClipboard: () => {}, skipLaunch: true, fetchOrigin: false }
      )

    const wt20 = dispatch(20).worktree
    const wt21 = dispatch(21).worktree
    const wt22 = dispatch(22).worktree
    const wt23 = dispatch(23).worktree
    const wt24 = dispatch(24).worktree

    git(wt20.worktreePath, ['commit', '--allow-empty', '-m', 'Completed work'])
    git(repoDir, ['merge', '--no-ff', wt20.branchName])
    git(repoDir, ['push', 'origin', 'main'])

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
        expect.objectContaining({ issueNumber: 23, reason: 'not_merged' }),
        expect.objectContaining({ issueNumber: 24 })
      ])
    )
    expect(existsSync(wt20.worktreePath)).toBe(false)
    expect(existsSync(wt21.worktreePath)).toBe(true)
    expect(existsSync(wt22.worktreePath)).toBe(true)
    expect(existsSync(wt23.worktreePath)).toBe(true)
    expect(existsSync(wt24.worktreePath)).toBe(true)

    // A push to a task branch is insufficient for either cleanup entry point.
    git(wt23.worktreePath, ['push', '-u', 'origin', 'rail/issue-23'])
    const mergeGc = cleanupCompletedWorktrees(db, {
      homeDir,
      targetIssueId: 'I_23',
      minAgeMs: 0
    })
    expect(mergeGc.removedNumbers).toEqual([])
    expect(mergeGc.skippedReasons).toEqual([expect.objectContaining({ reason: 'not_merged' })])
    expect(existsSync(wt23.worktreePath)).toBe(true)
    expect(git(repoDir, ['branch', '--list', wt20.branchName])).toContain(wt20.branchName)
    expect(db.listIssueWorktrees().map((w) => w.issueNumber).sort()).toEqual([21, 22, 23, 24])
  })

  it('protects locked or ahead worktrees on manual cleanup and computes ahead/behind preflight status', () => {
    const bareRemote = join(tmpRoot, 'remote-guard.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { encoding: 'utf8' })
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])
    git(repoDir, ['remote', 'set-head', 'origin', 'main'])

    db.setRepoLocalPath('acme/guard-repo', repoDir)
    const dispatchRes = dispatchIssueToAgent(
      db,
      {
        repoNameWithOwner: 'acme/guard-repo',
        issueId: 'I_31',
        issueNumber: 31,
        issueTitle: 'Dependency guard',
        issueUrl: 'https://github.com/acme/guard-repo/issues/31',
        agentCli: 'claude',
        terminalApp: 'terminal',
        prompt: 'Implement guard'
      },
      { homeDir, copyToClipboard: () => {}, skipLaunch: true, fetchOrigin: false }
    )

    // Create a local unpushed commit without tracking upstream -> aheadCount should be 1
    writeFileSync(join(dispatchRes.worktree.worktreePath, 'local.txt'), 'unpushed\n', 'utf8')
    git(dispatchRes.worktree.worktreePath, ['add', 'local.txt'])
    git(dispatchRes.worktree.worktreePath, ['commit', '-m', 'Local commit'])

    // Advance origin/main by 1 commit -> behindCount should be 1 when inspected with fetchOrigin
    const pusherDir = join(tmpRoot, 'pusher')
    execFileSync('git', ['clone', bareRemote, pusherDir], { encoding: 'utf8' })
    git(pusherDir, ['config', 'user.email', 'test@example.com'])
    git(pusherDir, ['config', 'user.name', 'Test User'])
    writeFileSync(join(pusherDir, 'upstream.txt'), 'upstream\n', 'utf8')
    git(pusherDir, ['add', 'upstream.txt'])
    git(pusherDir, ['commit', '-m', 'Upstream commit'])
    git(pusherDir, ['push', 'origin', 'main'])

    const inspected = inspectWorktreeStatus(dispatchRes.worktree, { fetchOrigin: true })
    expect(inspected.aheadCount).toBe(1)
    expect(inspected.behindCount).toBe(1)
    expect(inspected.baseRef).toBe('origin/main')
    expect(inspected.locked).toBe(false)

    // Non-force manual cleanup refuses removal due to unpushed commit (aheadCount > 0)
    const worktreesRoot = join(homeDir, '.rail', 'worktrees')
    const dispatchDir = join(homeDir, '.rail', 'dispatch')
    const refusedAhead = cleanupIssueWorktree({
      record: dispatchRes.worktree,
      force: false,
      worktreesRoot,
      dispatchDir
    })
    expect(refusedAhead.removed).toBe(false)
    expect(refusedAhead.needsForce).toBe(true)
    expect(refusedAhead.aheadCount).toBe(1)

    // Freeze / lock worktree -> git porcelain shows locked and auto-cleanup skips
    const lockedRecord = setRecordedWorktreeLock(db, {
      repoNameWithOwner: 'acme/guard-repo', issueNumber: 31, locked: true, reason: 'manual'
    })
    expect(inspectWorktreeStatus(lockedRecord)).toMatchObject({ manualLocked: true, nativeLocked: true })

    const autoCheck = checkWorktreeSafeForAutoCleanup(lockedRecord, {
      worktreesRoot,
      minAgeMs: 0,
      nowMs: Date.now() + 10_000
    })
    expect(autoCheck.safe).toBe(false)
    expect(autoCheck.reason).toBe('locked')

    const refusedLocked = cleanupIssueWorktree({
      record: lockedRecord,
      force: false,
      worktreesRoot,
      dispatchDir
    })
    expect(refusedLocked.removed).toBe(false)
    expect(refusedLocked.error).toContain('held')

    // Force may discard local changes after explicit confirmation, while a hold still applies.
    const forced = cleanupIssueWorktree({
      record: lockedRecord,
      force: true,
      deleteBranch: true,
      worktreesRoot,
      dispatchDir
    })
    expect(forced.removed).toBe(false)
    expect(existsSync(lockedRecord.worktreePath)).toBe(true)
  })

  function dependencyIssue(issues: number[] = [], number = 51): RailIssue {
    return {
      projectItemId: `PVTI_${number}`,
      issueId: `I_${number}`,
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'acme/sample-repo',
      number,
      title: `Issue ${number}`,
      body: '',
      url: `https://github.com/acme/sample-repo/issues/${number}`,
      state: 'OPEN',
      stateReason: null,
      statusOptionId: null,
      statusName: 'In Progress',
      priorityOptionId: null,
      priorityName: null,
      parentIssueId: null,
      subIssuesTotal: 0,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      agentSessionsJson: JSON.stringify([
        { provider: 'claude', label: 'Claude', status: 'running', source: 'comment' }
      ]),
      blockedByJson: JSON.stringify(issues.map((issueNumber) => ({
        id: `I_${issueNumber}`,
        number: issueNumber,
        title: `Prerequisite ${issueNumber}`,
        state: 'OPEN',
        url: `https://github.com/acme/sample-repo/issues/${issueNumber}`,
        repoNameWithOwner: 'acme/sample-repo'
      }))),
      updatedAt: '2026-12-08T00:00:00Z',
      pendingSync: false
    }
  }

  function applyDependencyState(issue: RailIssue) {
    db.replaceProjectIssues('PVT_1', [issue])
    return syncWorktreeLocksForIssues(db, [issue])
  }

  function toggleManualHold(locked: boolean) {
    return setRecordedWorktreeLock(db, {
      repoNameWithOwner: 'acme/sample-repo', issueNumber: 51, locked, reason: 'manual'
    })
  }

  function cachedWorktree() {
    return db.getIssueWorktree('acme/sample-repo', 51)!
  }

  function nativeLockLine(worktreePath: string): string | undefined {
    const canonicalPath = realpathSync(worktreePath)
    return git(repoDir, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')
      .map((entry) => entry.split('\0'))
      .find(([path]) => path === `worktree ${canonicalPath}`)
      ?.find((line) => line === 'locked' || line.startsWith('locked '))
  }

  it('freezes an automatically held worktree in Git and thaws it when the blocker closes', async () => {
    const result = dispatch(51)
    const path = result.worktree.worktreePath
    const blocked = dependencyIssue([50])
    expect(applyDependencyState(blocked)).toMatchObject({ lockedNumbers: [51], failedNumbers: [] })
    expect(nativeLockLine(path)).toMatch(/^locked Rail hold /)
    expect(cachedWorktree()).toMatchObject({ locked: false, blockerReason: 'Blocked by #50' })
    expect(preflightIssueWorktree(db, 'acme/sample-repo', 51)).toMatchObject({
      exists: true, locked: true, nativeLocked: true, lockReason: 'Blocked by #50', runningSessionsCount: 1
    })
    expect(() => git(repoDir, ['worktree', 'remove', path])).toThrow()
    const movedPath = `${path}-moved`
    renameSync(path, movedPath)
    try {
      expect(git(repoDir, ['worktree', 'prune', '--dry-run', '--verbose', '--expire', 'now'])).toBe('')
    } finally {
      renameSync(movedPath, path)
    }

    db.close()
    db = new RailDatabase(join(tmpRoot, 'rail.db'))
    await db.init()
    const closed = { ...blocked, blockedByJson: blocked.blockedByJson!.replace('OPEN', 'CLOSED') }
    expect(applyDependencyState(closed)).toMatchObject({ unlockedNumbers: [51], failedNumbers: [] })
    expect(nativeLockLine(path)).toBeUndefined()
    expect(cachedWorktree()).toMatchObject({ locked: false, blockerReason: null, nativeLockToken: null })
  })

  it.each(['manual', 'dependency'])('keeps the Git lock when the %s hold was established first', (first) => {
    const path = dispatch(51).worktree.worktreePath
    if (first === 'manual') {
      toggleManualHold(true)
      const originalLock = nativeLockLine(path)
      applyDependencyState(dependencyIssue([50]))
      applyDependencyState(dependencyIssue())
      expect(cachedWorktree()).toMatchObject({ locked: true, blockerReason: null })
      expect(nativeLockLine(path)).toBe(originalLock)
      toggleManualHold(false)
    } else {
      applyDependencyState(dependencyIssue([50]))
      const originalLock = nativeLockLine(path)
      toggleManualHold(true)
      toggleManualHold(false)
      expect(cachedWorktree()).toMatchObject({ locked: false, blockerReason: 'Blocked by #50' })
      expect(nativeLockLine(path)).toBe(originalLock)
      applyDependencyState(dependencyIssue())
    }
    expect(nativeLockLine(path)).toBeUndefined()
  })

  it.each([true, false])('leaves externally managed and legacy native locks in place (legacy = %s)', (legacy) => {
    const path = dispatch(51).worktree.worktreePath
    const externalReason = legacy ? 'Blocked by #50' : 'External lock'
    git(repoDir, ['worktree', 'lock', '--reason', externalReason, path])
    if (legacy) db.setIssueWorktreeLock('acme/sample-repo', 51, true, externalReason)

    applyDependencyState(dependencyIssue([50]))
    toggleManualHold(true)
    applyDependencyState(dependencyIssue())
    toggleManualHold(false)
    expect(cachedWorktree()).toMatchObject({ locked: false, blockerReason: null, nativeLockToken: null })
    expect(nativeLockLine(path)).toBe(`locked ${externalReason}`)
  })

  it('leaves a replacement native lock in place when Git no longer reports the Rail token', () => {
    const path = dispatch(51).worktree.worktreePath
    applyDependencyState(dependencyIssue([50]))
    expect(nativeLockLine(path)).toMatch(/^locked Rail hold /)
    git(repoDir, ['worktree', 'unlock', path])
    git(repoDir, ['worktree', 'lock', '--reason', 'Replacement lock', path])

    expect(applyDependencyState(dependencyIssue())).toMatchObject({ unlockedNumbers: [], failedNumbers: [] })
    expect(cachedWorktree()).toMatchObject({ blockerReason: null, nativeLockToken: null })
    expect(nativeLockLine(path)).toBe('locked Replacement lock')
  })

  it('keeps the logical hold on failed Git commands and retries the native lock and unlock', () => {
    const path = dispatch(51).worktree.worktreePath
    const commands = vi.mocked(execFileSync)
    const run = commands.getMockImplementation()!
    let refused: 'lock' | 'unlock' | null = 'lock'
    commands.mockImplementation((command, args, options) => {
      if (refused && command === 'git' && args?.[2] === 'worktree' && args[3] === refused) {
        throw Object.assign(new Error('Git refused'), { stderr: 'Git refused' })
      }
      return run(command, args, options)
    })
    try {
      const blocked = dependencyIssue([50])
      expect(applyDependencyState(blocked)).toMatchObject({ lockedNumbers: [], failedNumbers: [51] })
      expect(inspectWorktreeStatus(cachedWorktree())).toMatchObject({ locked: true, nativeLocked: false })
      expect(requestRemoval(51, true)).toMatchObject({ removed: false })
      refused = null
      expect(applyDependencyState(blocked)).toMatchObject({ lockedNumbers: [51], failedNumbers: [] })
      const nativeLock = nativeLockLine(path)

      expect(applyDependencyState({ ...blocked, blockedByJson: 'null' })).toMatchObject({
        unlockedNumbers: [], failedNumbers: []
      })
      expect(nativeLockLine(path)).toBe(nativeLock)
      refused = 'unlock'
      expect(applyDependencyState(dependencyIssue())).toMatchObject({
        unlockedNumbers: [], failedNumbers: [51]
      })
      expect(cachedWorktree().blockerReason).toBe('Blocked by #50')
      expect(nativeLockLine(path)).toBe(nativeLock)
      refused = null
      expect(applyDependencyState(dependencyIssue())).toMatchObject({ unlockedNumbers: [51], failedNumbers: [] })
      expect(nativeLockLine(path)).toBeUndefined()
    } finally {
      commands.mockImplementation(run)
    }
  })

  it('validates current locally synced blockers before a desktop dispatch can create a worktree', () => {
    const unblocked = dependencyIssue()
    db.setRepoLocalPath(unblocked.repoNameWithOwner, repoDir)
    const input = {
      repoNameWithOwner: unblocked.repoNameWithOwner,
      issueId: unblocked.issueId,
      issueNumber: unblocked.number,
      issueTitle: unblocked.title,
      issueUrl: unblocked.url,
      agentCli: 'claude',
      terminalApp: 'terminal',
      prompt: 'Use the IPC service'
    } as const
    const copyToClipboard = vi.fn()
    const opts = { homeDir, copyToClipboard, skipLaunch: true, fetchOrigin: false }

    db.replaceProjectIssues('PVT_1', [dependencyIssue([50, 52])])
    expect(() => dispatchIssueFromDesktop(db, input, opts)).toThrow('Dispatch blocked by #50, #52')
    expect(() => dispatchIssueFromDesktop(db, { ...input, confirmedBlockerIds: ['I_50'] }, opts))
      .toThrow('Confirm the current dependencies')
    expect(() => dispatchIssueFromDesktop(db, { ...input, issueId: 'different-id' }, opts))
      .toThrow('Dependency state is unavailable')
    expect(cachedWorktree()).toBeNull()
    expect(existsSync(join(homeDir, '.rail', 'worktrees'))).toBe(false)
    expect(copyToClipboard).not.toHaveBeenCalled()

    const confirmed = dispatchIssueFromDesktop(db, {
      ...input, confirmedBlockerIds: ['I_52', 'I_50']
    }, opts)
    expect(confirmed.worktree).toMatchObject({ locked: true, nativeLocked: true })
    expect(nativeLockLine(confirmed.worktree.worktreePath)).toMatch(/^locked Rail hold /)

    db.replaceProjectIssues('PVT_1', [unblocked])
    expect(dispatchIssueFromDesktop(db, input, opts).worktree.nativeLocked).toBe(false)
    expect(nativeLockLine(confirmed.worktree.worktreePath)).toBeUndefined()
  })

  it('reserves dispatch before terminal handoff and releases after the launcher exits', async () => {
    db.setRepoLocalPath('acme/sample-repo', repoDir)
    const input = {
      repoNameWithOwner: 'acme/sample-repo',
      issueId: 'I_60',
      issueNumber: 60,
      issueTitle: 'Dispatch once',
      issueUrl: 'https://github.com/acme/sample-repo/issues/60',
      agentCli: 'claude',
      terminalApp: 'terminal',
      prompt: 'First dispatch'
    } as const
    const options = { homeDir, fetchOrigin: false, copyToClipboard: () => {} }
    const duplicate = () => dispatchIssueToAgent(db, { ...input, prompt: 'Second dispatch' }, {
      ...options, skipLaunch: true
    })
    let command = ''
    expect(() => dispatchIssueToAgent(db, input, {
      ...options, launch: (terminal) => {
        command = terminal.command
        expect(duplicate).toThrow('already reserved')
        throw new Error('Terminal launch failed')
      }
    })).toThrow('Terminal launch failed')

    const stale = spawn('/bin/bash', ['-c', command], { stdio: 'ignore' })
    expect(await once(stale, 'exit')).toEqual([1, null])
    const result = dispatchIssueToAgent(db, input, {
      ...options, launch: (terminal) => { command = terminal.command }
    })
    expect(duplicate).toThrow('already reserved')
    expect(requestRemoval(60, true)).toMatchObject({ removed: false })
    expect(readFileSync(result.launcherPath.replace('.launch.sh', '.prompt.txt'), 'utf8')).toBe('First dispatch')

    // Run the generated Bash wrapper with a harmless agent and shell.
    writeFileSync(result.launcherPath, readFileSync(result.launcherPath, 'utf8')
      .replace(/^AGENT_BIN=.*$/m, 'AGENT_BIN=/usr/bin/true')
      .replace(/^copy_prompt_clipboard$/m, ':'))
    const launcher = spawn('/bin/bash', ['-c', command], {
      stdio: 'ignore', env: { ...process.env, SHELL: '/usr/bin/true' }
    })
    expect(await once(launcher, 'exit')).toEqual([0, null])
    expect(duplicate().reusedWorktree).toBe(true)
  })

  it('ignores .gitignored artifacts during cleanup while still blocking real untracked files', () => {
    const bareRemote = join(tmpRoot, 'remote-ignored.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { encoding: 'utf8' })
    writeFileSync(join(repoDir, '.gitignore'), 'dist/\n.DS_Store\n')
    git(repoDir, ['add', '.gitignore'])
    git(repoDir, ['commit', '-m', 'Add gitignore'])
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])
    git(repoDir, ['remote', 'set-head', 'origin', 'main'])

    const r61 = dispatch(61)
    const r62 = dispatch(62)

    mkdirSync(join(r61.worktree.worktreePath, 'dist'), { recursive: true })
    writeFileSync(join(r61.worktree.worktreePath, 'dist', 'bundle.js'), 'console.log(1)\n')
    writeFileSync(join(r61.worktree.worktreePath, '.DS_Store'), 'junk')

    // Non-ignored untracked file must still trigger needsForce
    mkdirSync(join(r62.worktree.worktreePath, 'dist'), { recursive: true })
    writeFileSync(join(r62.worktree.worktreePath, 'dist', 'bundle.js'), 'console.log(1)\n')
    writeFileSync(join(r62.worktree.worktreePath, 'real-notes.txt'), 'keep me')

    expect(requestRemoval(61, false)).toMatchObject({ removed: true })
    expect(existsSync(r61.worktree.worktreePath)).toBe(false)

    expect(requestRemoval(62, false)).toMatchObject({ removed: false, needsForce: true, dirtyCount: 1 })
    expectPreserved(r62)
  })

  it('supports squash-merged PR cleanup via confirmed or cached merged headRefOid without false positives', () => {
    const bareRemote = join(tmpRoot, 'remote-squash.git')
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote], { encoding: 'utf8' })
    git(repoDir, ['remote', 'set-url', 'origin', bareRemote])
    git(repoDir, ['push', '-u', 'origin', 'main'])
    git(repoDir, ['remote', 'set-head', 'origin', 'main'])

    const wt70 = dispatch(70).worktree
    writeFileSync(join(wt70.worktreePath, 'squash.txt'), 'squashed feature\n')
    git(wt70.worktreePath, ['add', 'squash.txt'])
    git(wt70.worktreePath, ['commit', '-m', 'Squash source commit'])
    const branchHeadOid = git(wt70.worktreePath, ['rev-parse', 'HEAD'])

    // Squash commit on origin/main has a different SHA, so HEAD is NOT an ancestor of origin/main
    writeFileSync(join(repoDir, 'squash.txt'), 'squashed feature\n')
    git(repoDir, ['add', 'squash.txt'])
    git(repoDir, ['commit', '-m', 'feat: squash (#70)'])
    git(repoDir, ['push', 'origin', 'main'])

    // Without merge evidence, both manual non-force and auto-cleanup block
    expect(requestRemoval(70, false)).toMatchObject({ removed: false, needsForce: true, aheadCount: 1 })
    expect(
      checkWorktreeSafeForAutoCleanup(wt70, {
        worktreesRoot: join(homeDir, '.rail', 'worktrees')
      })
    ).toEqual({ safe: false, reason: 'not_merged' })

    // Stacked PR merged into a non-default base branch must NOT satisfy default-branch merge check
    const stackedPr: RailPullRequest = {
      id: 'PR_STACKED',
      accountLogin: 'alice',
      repoNameWithOwner: 'acme/sample-repo',
      number: 700,
      title: 'Stacked',
      body: '',
      url: 'https://github.com/acme/sample-repo/pull/700',
      state: 'MERGED',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefName: wt70.branchName,
      headRefOid: branchHeadOid,
      baseRefName: 'feature-parent',
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      checksState: 'SUCCESS',
      authorLogin: 'alice',
      authorAvatarUrl: '',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
      mergedAt: '2026-12-10T00:00:00Z',
      closingIssues: []
    }
    expect(
      checkWorktreeSafeForAutoCleanup(wt70, {
        worktreesRoot: join(homeDir, '.rail', 'worktrees'),
        mergedPullRequests: [stackedPr]
      })
    ).toEqual({ safe: false, reason: 'not_merged' })

    // Extra local commit after the merged SHA must NOT match the old confirmed/PR SHA
    const wt71 = dispatch(71).worktree
    writeFileSync(join(wt71.worktreePath, 'part1.txt'), 'part 1\n')
    git(wt71.worktreePath, ['add', 'part1.txt'])
    git(wt71.worktreePath, ['commit', '-m', 'Part 1'])
    const pr71HeadOid = git(wt71.worktreePath, ['rev-parse', 'HEAD'])
    writeFileSync(join(wt71.worktreePath, 'part2.txt'), 'part 2\n')
    git(wt71.worktreePath, ['add', 'part2.txt'])
    git(wt71.worktreePath, ['commit', '-m', 'Part 2 unpushed'])
    expect(
      checkWorktreeSafeForAutoCleanup(wt71, {
        worktreesRoot: join(homeDir, '.rail', 'worktrees'),
        confirmedMergedHeadOids: new Set([pr71HeadOid.toLowerCase()])
      })
    ).toEqual({ safe: false, reason: 'not_merged' })

    // Cached MERGED PR targeting default branch 'main' with matching headRefOid enables safe cleanup
    db.upsertAccount({ login: 'alice', nodeId: 'U_1', avatarUrl: '', source: 'pat' })
    db.replaceRepoPullRequests('alice', 'acme/sample-repo', [{ ...stackedPr, baseRefName: 'main' }])
    expect(requestRemoval(70, false)).toMatchObject({ removed: true })
    expect(existsSync(wt70.worktreePath)).toBe(false)
    expect(db.getIssueWorktree('acme/sample-repo', 70)).toBeNull()
  })

  it('clears stale DB records when the worktree directory is already missing on disk', () => {
    const result = dispatch(75)
    rmSync(result.worktree.worktreePath, { recursive: true, force: true })
    expect(existsSync(result.worktree.worktreePath)).toBe(false)

    const removed = requestRemoval(75, false)
    expect(removed).toMatchObject({ removed: true, deletedBranch: true })
    expect(db.getIssueWorktree('acme/sample-repo', 75)).toBeNull()
    expect(existsSync(result.launcherPath)).toBe(false)
  })
})
