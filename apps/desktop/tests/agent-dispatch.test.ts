import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getOpenBlockers,
  isBotPullRequest,
  parseBlockedBy,
  resolvePrLinkedIssues,
  resolvePrProjects
} from '../src/shared/helpers'
import type { RailIssue, RailProject } from '../src/shared/types'
import {
  buildIssueBranchName,
  buildIssueWorktreePath,
  buildRepoWorktreeSlug,
  buildTerminalAppleScript,
  compressHomePath,
  DISPATCH_AGENT_SPECS,
  formatDispatchPrompt,
  parseGitHubRepoFromRemoteUrl,
  renderAgentInstallScript,
  renderDispatchLauncherScript,
  renderWarpLaunchConfigYaml,
  shellSingleQuote
} from '../src/shared/agent-dispatch'

describe('agent-dispatch helpers', () => {
  it('builds deterministic repo slug, worktree path, and branch name', () => {
    expect(buildRepoWorktreeSlug('acme-org/web-app')).toBe('acme-org--web-app')
    expect(buildRepoWorktreeSlug('../weird/repo name')).toBe('repo--weird--repo-name')
    expect(buildIssueWorktreePath('/tmp/.rail/worktrees', 'acme-org/web-app', 16)).toBe(
      '/tmp/.rail/worktrees/acme-org--web-app/issue-16'
    )
    expect(buildIssueBranchName(16)).toBe('rail/issue-16')
  })

  it('parses GitHub owner/repo from SSH and HTTPS remotes', () => {
    expect(parseGitHubRepoFromRemoteUrl('https://github.com/Acme/App.git')).toBe('acme/app')
    expect(parseGitHubRepoFromRemoteUrl('https://github.com/Acme/App')).toBe('acme/app')
    expect(parseGitHubRepoFromRemoteUrl('git@github.com:Acme/App.git')).toBe('acme/app')
    expect(parseGitHubRepoFromRemoteUrl('ssh://git@github.com/Acme/App.git')).toBe('acme/app')
    expect(parseGitHubRepoFromRemoteUrl('not a url')).toBeNull()
  })

  it('compresses home directory prefixes cleanly', () => {
    expect(compressHomePath('/Users/example/dev/repo', '/Users/example')).toBe('~/dev/repo')
    expect(compressHomePath('/Users/example', '/Users/example')).toBe('~')
    expect(compressHomePath('/opt/other/repo', '/Users/example')).toBe('/opt/other/repo')
  })

  it('formats dispatch prompts with isolated worktree branch context', () => {
    const issue = {
      number: 16,
      title: 'Dispatch Issue to Agent TUI',
      repoNameWithOwner: 'acme/rail',
      url: 'https://github.com/acme/rail/issues/16'
    }
    const en = formatDispatchPrompt(issue, 'en-US')
    expect(en).toContain('gh issue view 16 -R acme/rail')
    expect(en).toContain('`rail/issue-16`')
    expect(en).not.toContain('rail-kanban')

    const zh = formatDispatchPrompt(issue, 'zh-CN', { branchName: 'rail/issue-16' })
    expect(zh).toContain('gh issue view 16 -R acme/rail')
    expect(zh).toContain('`rail/issue-16`')
    expect(zh).not.toContain('rail-kanban')
  })

  it('shell-quotes special characters safely', () => {
    expect(shellSingleQuote("it's a $test")).toBe("'it'\\''s a $test'")
  })

  it('renders valid Bash 3.2 direct-TUI launcher scripts for all 9 agents without auto-sending prompts', () => {
    expect(DISPATCH_AGENT_SPECS.length).toBe(9)
    for (const spec of DISPATCH_AGENT_SPECS) {
      expect(spec.installCommand.trim().length).toBeGreaterThan(0)
      expect(spec.docsUrl.startsWith('https://')).toBe(true)

      const script = renderDispatchLauncherScript({
        agentCli: spec.id,
        agentBinaryPath: `/usr/local/bin/${spec.binary}`,
        worktreePath: '/tmp/.rail/worktrees/acme--app/issue-16',
        promptFilePath: '/tmp/.rail/dispatch/acme--app--issue-16.prompt.txt',
        branchName: 'rail/issue-16',
        issueNumber: 16,
        repoNameWithOwner: 'acme/app'
      })

      expect(script).toContain('#!/bin/bash')
      expect(script).not.toContain('$HOME/.rail/bin')
      expect(script).toContain('export PATH="$HOME/.local/bin:')
      expect(script).toContain('pbcopy < "$PROMPT_FILE"')
      expect(script).toContain('Cmd+V')
      expect(script).toContain('\n"$AGENT_BIN"\n')
      expect(script).not.toContain('LAUNCH_ACTION')
      expect(script).not.toContain('read -r choice')
      expect(script).not.toContain('--query-file')
      expect(script).not.toContain('--prompt-file')
      expect(script).not.toContain('--prompt')
      expect(script).not.toContain('-i "$(cat')
      expect(script).not.toMatch(/\$\{[^}]+,,\}/)
      expect(script).not.toContain('declare -A')

      // Validate syntax with system bash -n
      execFileSync('/bin/bash', ['-n'], { input: script, encoding: 'utf8' })

      const installScript = renderAgentInstallScript({ agentCli: spec.id })
      expect(installScript).toContain('#!/bin/bash')
      expect(installScript).toContain(spec.installCommand)
      expect(installScript).toContain('cd "$HOME"')
      expect(installScript).not.toContain('$HOME/.rail/bin')
      expect(installScript).not.toContain('PROMPT_FILE')
      expect(installScript).not.toContain('worktrees')
      expect(installScript).not.toMatch(/\$\{[^}]+,,\}/)
      expect(installScript).not.toContain('declare -A')
      execFileSync('/bin/bash', ['-n'], { input: installScript, encoding: 'utf8' })
    }
  })

  it('renders Warp launch YAML and terminal AppleScripts safely', () => {
    const yaml = renderWarpLaunchConfigYaml({
      name: 'rail-dispatch',
      tabTitle: '#16 Claude Code',
      cwd: '/tmp/wt/issue-16',
      command: "/bin/bash '/tmp/launch.sh'"
    })
    expect(yaml).toContain('name: "rail-dispatch"')
    expect(yaml).toContain('cwd: "/tmp/wt/issue-16"')

    const ghostty = buildTerminalAppleScript('ghostty', {
      cwd: '/tmp/wt/issue-16',
      command: "/bin/bash '/tmp/launch.sh'"
    })
    expect(ghostty).toContain('tell application "Ghostty"')
    expect(ghostty).toContain('initial working directory')

    const iterm = buildTerminalAppleScript('iterm2', {
      cwd: '/tmp/wt/issue-16',
      command: "/bin/bash '/tmp/launch.sh'"
    })
    expect(iterm).toContain('tell application "iTerm"')
    expect(iterm).toContain('write text')

    const term = buildTerminalAppleScript('terminal', {
      cwd: '/tmp/wt/issue-16',
      command: "/bin/bash '/tmp/launch.sh'"
    })
    expect(term).toContain('tell application "Terminal"')
    expect(term).toContain('do script')
  })

  it('auto-applies macOS system proxy when unset and supports retry on install failure', () => {
    const script = renderAgentInstallScript({ agentCli: 'droid' })
    expect(script).toContain('apply_macos_system_proxy')
    expect(script).toContain('scutil --proxy')
    expect(script).toContain('no_proxy')
    expect(script).toContain('[Enter/r] Retry  [q] Shell only:')

    const fnStart = script.indexOf('apply_macos_system_proxy() {')
    const fnEnd = script.indexOf('\nprintf "\\n=== Rail: Install')
    expect(fnStart).toBeGreaterThan(-1)
    expect(fnEnd).toBeGreaterThan(fnStart)
    const proxyFn = script.slice(fnStart, fnEnd)

    const tmp = mkdtempSync(join(tmpdir(), 'rail-proxy-test-'))
    try {
      const mockScutil = join(tmp, 'scutil')
      writeFileSync(
        mockScutil,
        [
          '#!/bin/sh',
          'cat <<\'EOF\'',
          '<dictionary> {',
          '  HTTPEnable : 1',
          '  HTTPPort : 18080',
          '  HTTPProxy : 127.0.0.1',
          '  HTTPSEnable : 1',
          '  HTTPSPort : 18080',
          '  HTTPSProxy : 127.0.0.1',
          '}',
          'EOF'
        ].join('\n'),
        { mode: 0o755 }
      )

      const appliedOut = execFileSync(
        '/bin/bash',
        [
          '-c',
          `${proxyFn}\napply_macos_system_proxy\nprintf "http=%s|https=%s|no=%s" "$http_proxy" "$https_proxy" "$no_proxy"`
        ],
        {
          encoding: 'utf8',
          env: { PATH: `${tmp}:/usr/bin:/bin` }
        }
      )
      expect(appliedOut).toContain('http=http://127.0.0.1:18080|https=http://127.0.0.1:18080|no=localhost,127.0.0.1,::1')

      const preservedOut = execFileSync(
        '/bin/bash',
        [
          '-c',
          `${proxyFn}\napply_macos_system_proxy\nprintf "http=%s|https=%s" "\${http_proxy:-}" "$https_proxy"`
        ],
        {
          encoding: 'utf8',
          env: { PATH: `${tmp}:/usr/bin:/bin`, https_proxy: 'http://127.0.0.1:19090' }
        }
      )
      expect(preservedOut).toBe('http=|https=http://127.0.0.1:19090')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('enriches reused worktree prompts with resume/rebase guidance in zh-CN and en-US', () => {
    const issue = {
      number: 31,
      title: 'Dependency guard',
      repoNameWithOwner: 'acme/rail',
      url: 'https://github.com/acme/rail/issues/31'
    }
    const en = formatDispatchPrompt(issue, 'en-US', {
      branchName: 'rail/issue-31',
      resumeContext: {
        reused: true,
        behindCount: 3,
        aheadCount: 1,
        dirtyCount: 2,
        baseRef: 'origin/main'
      }
    })
    expect(en).toContain('Resuming existing isolated git worktree')
    expect(en).toContain('3 commit(s) behind `origin/main`')
    expect(en).toContain('2 uncommitted change(s)')

    const zh = formatDispatchPrompt(issue, 'zh-CN', {
      branchName: 'rail/issue-31',
      resumeContext: {
        reused: true,
        behindCount: 2,
        aheadCount: 0,
        dirtyCount: 1,
        baseRef: 'origin/main'
      }
    })
    expect(zh).toContain('正在恢复已有隔离 git worktree')
    expect(zh).toContain('落后 `origin/main` 共 2 个提交')
    expect(zh).toContain('1 项未提交修改')
  })

  it('parses blockedByJson and filters resolved blockers using local issue statuses', () => {
    const issue = {
      blockedByJson: JSON.stringify([
        {
          id: 'I_1',
          number: 1,
          title: 'Remote open, local Done',
          state: 'OPEN',
          url: 'https://github.com/acme/rail/issues/1',
          repoNameWithOwner: 'acme/rail'
        },
        {
          id: 'I_2',
          number: 2,
          title: 'Still open',
          state: 'OPEN',
          url: 'https://github.com/acme/rail/issues/2',
          repoNameWithOwner: 'acme/rail'
        },
        {
          id: 'I_3',
          number: 3,
          title: 'Already closed remotely',
          state: 'CLOSED',
          url: 'https://github.com/acme/rail/issues/3',
          repoNameWithOwner: 'acme/rail'
        }
      ])
    }

    expect(parseBlockedBy(issue)).toHaveLength(3)

    const localIssues = [
      { issueId: 'I_1', state: 'OPEN', statusName: 'Done' },
      { issueId: 'I_2', state: 'OPEN', statusName: 'In Progress' }
    ] as RailIssue[]

    const open = getOpenBlockers(issue, localIssues)
    expect(open.map((b) => b.number)).toEqual([2])
  })

  it('resolves PR linked issues via closingIssues, body keywords, and branch fallback plus matching Projects & bots', () => {
    const issues = [
      {
        issueId: 'I_30',
        projectItemId: 'PVTI_30',
        projectId: 'PVT_RAIL',
        repoNameWithOwner: 'acme/rail',
        number: 30,
        title: 'PR UX',
        state: 'OPEN',
        statusName: 'In Review',
        url: 'https://github.com/acme/rail/issues/30'
      },
      {
        issueId: 'I_31',
        projectItemId: 'PVTI_31',
        projectId: 'PVT_RAIL',
        repoNameWithOwner: 'acme/rail',
        number: 31,
        title: 'Dependency guard',
        state: 'OPEN',
        statusName: 'In Review',
        url: 'https://github.com/acme/rail/issues/31'
      },
      {
        issueId: 'I_16',
        projectItemId: 'PVTI_16',
        projectId: 'PVT_OTHER',
        repoNameWithOwner: 'acme/other',
        number: 16,
        title: 'Dispatch worktrees',
        state: 'OPEN',
        statusName: 'In Progress',
        url: 'https://github.com/acme/other/issues/16'
      }
    ] as RailIssue[]

    const projects = [
      {
        id: 'PVT_RAIL',
        title: 'Rail Board',
        closed: false,
        defaultRepoNameWithOwner: 'acme/rail'
      },
      {
        id: 'PVT_OTHER',
        title: 'Other Board',
        closed: false,
        defaultRepoNameWithOwner: 'acme/other'
      },
      {
        id: 'PVT_CLOSED',
        title: 'Archived Board',
        closed: true,
        defaultRepoNameWithOwner: 'acme/rail'
      }
    ] as RailProject[]

    // Stacked PR targeting non-default branch where GitHub closingIssues is empty
    const stackedPr = {
      repoNameWithOwner: 'acme/rail',
      body: 'Implements features.\nCloses #30\nFixes #31',
      headRefName: 'feat/prs-and-guards',
      closingIssues: []
    }
    const linkedFromBody = resolvePrLinkedIssues(stackedPr, issues)
    expect(linkedFromBody.map((i) => i.number)).toEqual([30, 31])
    expect(resolvePrProjects(stackedPr, linkedFromBody, projects, issues).map((p) => p.id)).toEqual([
      'PVT_RAIL'
    ])

    // Branch name fallback + repo fallback when body has no closing keyword
    const branchPr = {
      repoNameWithOwner: 'acme/other',
      body: '',
      headRefName: 'rail/issue-16',
      closingIssues: []
    }
    const linkedFromBranch = resolvePrLinkedIssues(branchPr, issues)
    expect(linkedFromBranch.map((i) => i.number)).toEqual([16])
    expect(resolvePrProjects(branchPr, [], projects, issues).map((p) => p.id)).toEqual(['PVT_OTHER'])

    // Bot detection
    expect(isBotPullRequest({ authorLogin: 'dependabot[bot]' })).toBe(true)
    expect(isBotPullRequest({ authorLogin: 'dependabot' })).toBe(true)
    expect(isBotPullRequest({ authorLogin: 'renovate' })).toBe(true)
    expect(isBotPullRequest({ authorLogin: 'alice' })).toBe(false)
  })
})
