import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildAgentLaunchLines,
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

    const zh = formatDispatchPrompt(issue, 'zh-CN', { branchName: 'rail/issue-16' })
    expect(zh).toContain('gh issue view 16 -R acme/rail')
    expect(zh).toContain('`rail/issue-16`')
  })

  it('shell-quotes special characters safely', () => {
    expect(shellSingleQuote("it's a $test")).toBe("'it'\\''s a $test'")
  })

  it('renders valid Bash 3.2 launcher scripts for all 9 agents in confirm and immediate modes', () => {
    expect(DISPATCH_AGENT_SPECS.length).toBe(9)
    for (const spec of DISPATCH_AGENT_SPECS) {
      expect(spec.installCommand.trim().length).toBeGreaterThan(0)
      expect(spec.docsUrl.startsWith('https://')).toBe(true)

      for (const launchMode of ['confirm', 'immediate'] as const) {
        const script = renderDispatchLauncherScript({
          agentCli: spec.id,
          agentBinaryPath: `/usr/local/bin/${spec.binary}`,
          worktreePath: '/tmp/.rail/worktrees/acme--app/issue-16',
          promptFilePath: '/tmp/.rail/dispatch/acme--app--issue-16.prompt.txt',
          branchName: 'rail/issue-16',
          issueNumber: 16,
          repoNameWithOwner: 'acme/app',
          launchMode
        })

        expect(script).toContain('#!/bin/bash')
        expect(script).toContain('PATH="$HOME/.rail/bin:')
        expect(script).not.toMatch(/\$\{[^}]+,,\}/)
        expect(script).not.toContain('declare -A')

        // Validate syntax with system bash -n
        execFileSync('/bin/bash', ['-n'], { input: script, encoding: 'utf8' })
      }

      const installScript = renderAgentInstallScript({ agentCli: spec.id })
      expect(installScript).toContain('#!/bin/bash')
      expect(installScript).toContain(spec.installCommand)
      expect(installScript).toContain('cd "$HOME"')
      expect(installScript).not.toContain('PROMPT_FILE')
      expect(installScript).not.toContain('worktrees')
      expect(installScript).not.toMatch(/\$\{[^}]+,,\}/)
      expect(installScript).not.toContain('declare -A')
      execFileSync('/bin/bash', ['-n'], { input: installScript, encoding: 'utf8' })
    }
  })

  it('builds expected CLI prompt invocations per agent', () => {
    expect(buildAgentLaunchLines('claude').withPrompt).toBe('"$AGENT_BIN" "$(cat "$PROMPT_FILE")"')
    expect(buildAgentLaunchLines('codex').withPrompt).toBe('"$AGENT_BIN" "$(cat "$PROMPT_FILE")"')
    expect(buildAgentLaunchLines('hermes').withPrompt).toBe('"$AGENT_BIN" chat --query-file "$PROMPT_FILE"')
    expect(buildAgentLaunchLines('gemini').withPrompt).toBe('"$AGENT_BIN" -i "$(cat "$PROMPT_FILE")"')
    expect(buildAgentLaunchLines('agy').withPrompt).toBe('"$AGENT_BIN" -i "$(cat "$PROMPT_FILE")"')
    expect(buildAgentLaunchLines('devin').withPrompt).toBe('"$AGENT_BIN" --prompt-file "$PROMPT_FILE"')
    expect(buildAgentLaunchLines('opencode').withPrompt).toBe('"$AGENT_BIN" --prompt "$(cat "$PROMPT_FILE")"')
    expect(buildAgentLaunchLines('amp').withPrompt).toBe('"$AGENT_BIN"')
    expect(buildAgentLaunchLines('droid').withPrompt).toBe('"$AGENT_BIN"')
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
})
