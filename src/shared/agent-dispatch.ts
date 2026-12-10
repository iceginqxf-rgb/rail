import { formatIssueAgentPrompt } from './issue-copy'
import type {
  AgentProviderId,
  DispatchAgentCliId,
  DispatchTerminalId,
  RailIssue
} from './types'

export interface DispatchAgentSpec {
  id: DispatchAgentCliId
  label: string
  provider: AgentProviderId
  binary: string
  installCommand: string
  docsUrl: string
}

export interface DispatchTerminalSpec {
  id: DispatchTerminalId
  label: string
  bundleId: string
  appNames: string[]
}

export const DISPATCH_AGENT_SPECS: readonly DispatchAgentSpec[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    provider: 'claude',
    binary: 'claude',
    installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code'
  },
  {
    id: 'codex',
    label: 'Codex',
    provider: 'codex',
    binary: 'codex',
    installCommand: 'npm install -g @openai/codex',
    docsUrl: 'https://github.com/openai/codex'
  },
  {
    id: 'droid',
    label: 'Factory Droid',
    provider: 'factory',
    binary: 'droid',
    installCommand: 'curl -fsSL https://app.factory.ai/cli | sh',
    docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart'
  },
  {
    id: 'hermes',
    label: 'Hermes',
    provider: 'hermes',
    binary: 'hermes',
    installCommand: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash',
    docsUrl: 'https://hermes-agent.nousresearch.com'
  },
  {
    id: 'amp',
    label: 'Amp',
    provider: 'amp',
    binary: 'amp',
    installCommand: 'curl -fsSL https://ampcode.com/install.sh | bash',
    docsUrl: 'https://ampcode.com'
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    provider: 'gemini',
    binary: 'gemini',
    installCommand: 'npm install -g @google/gemini-cli',
    docsUrl: 'https://github.com/google-gemini/gemini-cli'
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    provider: 'opencode',
    binary: 'opencode',
    installCommand: 'curl -fsSL https://opencode.ai/install | bash',
    docsUrl: 'https://opencode.ai'
  },
  {
    id: 'agy',
    label: 'Antigravity',
    provider: 'antigravity',
    binary: 'agy',
    installCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    docsUrl: 'https://antigravity.google/docs/getting-started'
  },
  {
    id: 'devin',
    label: 'Devin CLI',
    provider: 'devin',
    binary: 'devin',
    installCommand: 'curl -fsSL https://cli.devin.ai/install.sh | bash',
    docsUrl: 'https://cli.devin.ai'
  }
] as const

export const DISPATCH_TERMINAL_SPECS: readonly DispatchTerminalSpec[] = [
  { id: 'ghostty', label: 'Ghostty', bundleId: 'com.mitchellh.ghostty', appNames: ['Ghostty.app'] },
  { id: 'iterm2', label: 'iTerm2', bundleId: 'com.googlecode.iterm2', appNames: ['iTerm.app'] },
  { id: 'warp', label: 'Warp', bundleId: 'dev.warp.Warp-Stable', appNames: ['Warp.app'] },
  { id: 'terminal', label: 'Terminal', bundleId: 'com.apple.Terminal', appNames: ['Terminal.app'] }
] as const

const AGENT_SPEC_MAP = new Map<DispatchAgentCliId, DispatchAgentSpec>(
  DISPATCH_AGENT_SPECS.map((s) => [s.id, s])
)

export function isDispatchAgentCliId(v: unknown): v is DispatchAgentCliId {
  return (
    v === 'claude' ||
    v === 'codex' ||
    v === 'droid' ||
    v === 'hermes' ||
    v === 'amp' ||
    v === 'gemini' ||
    v === 'opencode' ||
    v === 'agy' ||
    v === 'devin'
  )
}

export function isDispatchTerminalId(v: unknown): v is DispatchTerminalId {
  return v === 'ghostty' || v === 'iterm2' || v === 'warp' || v === 'terminal'
}

export function getDispatchAgentSpec(id: DispatchAgentCliId): DispatchAgentSpec {
  return AGENT_SPEC_MAP.get(id) ?? DISPATCH_AGENT_SPECS[0]
}

export function normalizeRepoKey(repoNameWithOwner: string): string {
  return repoNameWithOwner.trim().toLowerCase()
}

export function makeWorktreeKey(repoNameWithOwner: string, issueNumber: number): string {
  return `${normalizeRepoKey(repoNameWithOwner)}#${issueNumber}`
}

export function sanitizePathSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  return cleaned || 'repo'
}

export function buildRepoWorktreeSlug(repoNameWithOwner: string): string {
  const parts = repoNameWithOwner
    .trim()
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(sanitizePathSegment)
  return parts.length > 0 ? parts.join('--') : 'repo'
}

export function buildIssueWorktreePath(
  worktreesRoot: string,
  repoNameWithOwner: string,
  issueNumber: number
): string {
  const root = worktreesRoot.replace(/\/+$/, '')
  const slug = buildRepoWorktreeSlug(repoNameWithOwner)
  const num = Math.max(0, Math.floor(issueNumber))
  return `${root}/${slug}/issue-${num}`
}

export function buildIssueBranchName(issueNumber: number): string {
  const num = Math.max(0, Math.floor(issueNumber))
  return `rail/issue-${num}`
}

export function compressHomePath(absPath: string, homeDir?: string): string {
  const trimmed = absPath.trim()
  if (!trimmed) return ''
  const home = (homeDir ?? '').replace(/\/+$/, '')
  if (!home) return trimmed
  if (trimmed === home) return '~'
  if (trimmed.startsWith(`${home}/`)) {
    return `~${trimmed.slice(home.length)}`
  }
  return trimmed
}

export function parseGitHubRepoFromRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed) return null

  const scpMatch = /^git@[^:]+:([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed)
  if (scpMatch) {
    return scpMatch[1].toLowerCase()
  }

  try {
    const parsed = new URL(trimmed)
    const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')
    if (parts.length >= 2) {
      const owner = parts[0]
      const repo = parts[1].replace(/\.git$/i, '')
      if (owner && repo) {
        return `${owner}/${repo}`.toLowerCase()
      }
    }
  } catch {
    return null
  }
  return null
}

export interface DispatchResumeContext {
  reused: boolean
  behindCount?: number
  aheadCount?: number
  dirtyCount?: number
  baseRef?: string | null
}

export function formatDispatchPrompt(
  issue: Pick<RailIssue, 'url' | 'repoNameWithOwner' | 'number' | 'title'>,
  lang: 'zh-CN' | 'en-US',
  opts?: { branchName?: string; resumeContext?: DispatchResumeContext }
): string {
  const base = formatIssueAgentPrompt(issue, lang)
  const branch = opts?.branchName?.trim() || buildIssueBranchName(issue.number)
  const resume = opts?.resumeContext
  if (!resume?.reused) {
    if (lang === 'zh-CN') {
      return `${base}\n当前已位于隔离的 git worktree（分支 \`${branch}\`），可直接在此目录开发与提交，无需污染主工作区。`
    }
    return `${base}\nYou are already inside an isolated git worktree on branch \`${branch}\`. Develop and commit directly here without touching the primary working tree.`
  }

  const baseRef = resume.baseRef?.trim() || 'origin/main'
  const behind = Math.max(0, resume.behindCount ?? 0)
  const ahead = Math.max(0, resume.aheadCount ?? 0)
  const dirty = Math.max(0, resume.dirtyCount ?? 0)

  if (lang === 'zh-CN') {
    const statusParts: string[] = []
    if (ahead > 0) statusParts.push(`${ahead} 个本地未推送提交`)
    if (dirty > 0) statusParts.push(`${dirty} 项未提交修改`)
    const wipHint =
      statusParts.length > 0 ? `（当前保留有 ${statusParts.join('、')}）` : ''
    const rebaseHint =
      behind > 0
        ? `当前分支落后 \`${baseRef}\` 共 ${behind} 个提交，请先执行 \`git fetch origin && git rebase ${baseRef}\` 同步前置变更后再继续开发。`
        : `建议先检查 \`git status\` 与现有改动，确认基线状态后再继续开发。`
    return `${base}\n正在恢复已有隔离 git worktree（分支 \`${branch}\`${wipHint}）。${rebaseHint}`
  }

  const statusPartsEn: string[] = []
  if (ahead > 0) statusPartsEn.push(`${ahead} unpushed local commit(s)`)
  if (dirty > 0) statusPartsEn.push(`${dirty} uncommitted change(s)`)
  const wipHintEn =
    statusPartsEn.length > 0 ? ` (preserving ${statusPartsEn.join(' and ')})` : ''
  const rebaseHintEn =
    behind > 0
      ? `This branch is ${behind} commit(s) behind \`${baseRef}\`. Run \`git fetch origin && git rebase ${baseRef}\` first to pull in prerequisite changes before continuing.`
      : `Inspect \`git status\` and existing changes first before continuing work.`
  return `${base}\nResuming existing isolated git worktree on branch \`${branch}\`${wipHintEn}. ${rebaseHintEn}`
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export interface RenderLauncherScriptOptions {
  agentCli: DispatchAgentCliId
  agentBinaryPath: string
  worktreePath: string
  promptFilePath: string
  branchName: string
  issueNumber: number
  repoNameWithOwner: string
  reservation?: { path: string; token: string }
}

/**
 * Generates a macOS Bash 3.2-compatible launcher script that runs inside the
 * target terminal tab within the isolated git worktree, copies the prompt to
 * the clipboard, and opens the Agent TUI directly without auto-sending.
 */
export function renderDispatchLauncherScript(opts: RenderLauncherScriptOptions): string {
  const spec = getDispatchAgentSpec(opts.agentCli)

  const shellCommand = opts.reservation ? '"${SHELL:-/bin/zsh}" -l' : 'exec "${SHELL:-/bin/zsh}" -l'
  const claim = opts.reservation ? [
    `RESERVATION=${shellSingleQuote(opts.reservation.path)}`,
    `TOKEN=${shellSingleQuote(opts.reservation.token)}`,
    '[ "${1:-}" = "$TOKEN" ] || exit 1',
    'TOKEN_DIR="$RESERVATION/$TOKEN"',
    '/bin/mkdir "$TOKEN_DIR/running" || exit 1',
    'release_reservation() {',
    '  /bin/rmdir "$TOKEN_DIR/running" "$TOKEN_DIR" "$RESERVATION" 2>/dev/null || true',
    '}',
    'trap release_reservation EXIT'
  ] : []
  const lines: string[] = [
    '#!/bin/bash',
    ...claim,
    'export PATH="$HOME/.rail/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    `export RAIL_DISPATCH_ISSUE=${shellSingleQuote(String(opts.issueNumber))}`,
    `export RAIL_DISPATCH_REPO=${shellSingleQuote(opts.repoNameWithOwner)}`,
    `export RAIL_DISPATCH_BRANCH=${shellSingleQuote(opts.branchName)}`,
    `export RAIL_DISPATCH_WORKTREE=${shellSingleQuote(opts.worktreePath)}`,
    `export RAIL_DISPATCH_AGENT=${shellSingleQuote(opts.agentCli)}`,
    '',
    `WORKTREE_DIR=${shellSingleQuote(opts.worktreePath)}`,
    `PROMPT_FILE=${shellSingleQuote(opts.promptFilePath)}`,
    `AGENT_BIN=${shellSingleQuote(opts.agentBinaryPath)}`,
    '',
    'cd "$WORKTREE_DIR" || exit 1',
    '',
    'copy_prompt_clipboard() {',
    '  if command -v pbcopy >/dev/null 2>&1 && [ -f "$PROMPT_FILE" ]; then',
    '    pbcopy < "$PROMPT_FILE" >/dev/null 2>&1 || true',
    '  fi',
    '}',
    '',
    'print_banner() {',
    '  printf "\\n=== Rail Dispatch: #%s (%s) ===\\n" "$RAIL_DISPATCH_ISSUE" "$RAIL_DISPATCH_REPO"',
    `  printf "Agent: %s  |  Branch: %s\\n" ${shellSingleQuote(spec.label)} "$RAIL_DISPATCH_BRANCH"`,
    '  printf "Worktree: %s\\n" "$WORKTREE_DIR"',
    '  printf "\\n--- Prompt (copied to clipboard) ---\\n"',
    '  if [ -f "$PROMPT_FILE" ]; then',
    '    cat "$PROMPT_FILE"',
    '  fi',
    '  printf "\\n-----------------------------------\\n"',
    '}',
    '',
    'copy_prompt_clipboard',
    'print_banner',
    '',
    'if ! command -v "$AGENT_BIN" >/dev/null 2>&1 && [ ! -x "$AGENT_BIN" ]; then',
    `  printf "\\n[Rail] Agent CLI '%s' was not found in PATH.\\n" "$AGENT_BIN"`,
    `  ${shellCommand}`,
    '  exit $?',
    'fi',
    `printf "\\n[Rail] Prompt copied to clipboard — select your model/effort in %s, then press Cmd+V to paste.\\n" ${shellSingleQuote(spec.label)}`,
    '"$AGENT_BIN"',
    '',
    shellCommand,
    ''
  ]

  return lines.join('\n')
}

/**
 * Generates a macOS Bash 3.2-compatible standalone installer script that runs
 * inside the target terminal without creating any git worktree or dispatching an issue.
 */
export function renderAgentInstallScript(opts: { agentCli: DispatchAgentCliId }): string {
  const spec = getDispatchAgentSpec(opts.agentCli)
  return [
    '#!/bin/bash',
    'export PATH="$HOME/.rail/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:$HOME/.volta/bin:$HOME/.npm-global/bin:$HOME/.opencode/bin:$HOME/.devin/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    'cd "$HOME" || true',
    '',
    'apply_macos_system_proxy() {',
    '  if [ -n "${http_proxy:-}${https_proxy:-}${HTTP_PROXY:-}${HTTPS_PROXY:-}${all_proxy:-}${ALL_PROXY:-}" ]; then',
    '    return 0',
    '  fi',
    '  if ! command -v scutil >/dev/null 2>&1; then',
    '    return 0',
    '  fi',
    '  PROXY_RAW="$(scutil --proxy 2>/dev/null || true)"',
    '  [ -n "$PROXY_RAW" ] || return 0',
    '  read_proxy_val() {',
    '    printf "%s\\n" "$PROXY_RAW" | awk -v k="$1" \'$1 == k && $2 == ":" { print $3; exit }\'',
    '  }',
    '  HTTP_EN="$(read_proxy_val HTTPEnable)"',
    '  HTTP_HOST="$(read_proxy_val HTTPProxy)"',
    '  HTTP_PORT="$(read_proxy_val HTTPPort)"',
    '  HTTPS_EN="$(read_proxy_val HTTPSEnable)"',
    '  HTTPS_HOST="$(read_proxy_val HTTPSProxy)"',
    '  HTTPS_PORT="$(read_proxy_val HTTPSPort)"',
    '  SOCKS_EN="$(read_proxy_val SOCKSEnable)"',
    '  SOCKS_HOST="$(read_proxy_val SOCKSProxy)"',
    '  SOCKS_PORT="$(read_proxy_val SOCKSPort)"',
    '',
    '  APPLIED_PROXY=""',
    '  if [ "$HTTPS_EN" = "1" ] && [ -n "$HTTPS_HOST" ] && [ -n "$HTTPS_PORT" ]; then',
    '    HTTPS_URL="http://${HTTPS_HOST}:${HTTPS_PORT}"',
    '    export https_proxy="$HTTPS_URL" HTTPS_PROXY="$HTTPS_URL"',
    '    APPLIED_PROXY="$HTTPS_URL"',
    '  fi',
    '  if [ "$HTTP_EN" = "1" ] && [ -n "$HTTP_HOST" ] && [ -n "$HTTP_PORT" ]; then',
    '    HTTP_URL="http://${HTTP_HOST}:${HTTP_PORT}"',
    '    export http_proxy="$HTTP_URL" HTTP_PROXY="$HTTP_URL"',
    '    if [ -z "${https_proxy:-}" ]; then',
    '      export https_proxy="$HTTP_URL" HTTPS_PROXY="$HTTP_URL"',
    '    fi',
    '    if [ -z "$APPLIED_PROXY" ]; then',
    '      APPLIED_PROXY="$HTTP_URL"',
    '    fi',
    '  elif [ -n "${https_proxy:-}" ]; then',
    '    export http_proxy="$https_proxy" HTTP_PROXY="$https_proxy"',
    '  fi',
    '',
    '  if [ -z "$APPLIED_PROXY" ] && [ "$SOCKS_EN" = "1" ] && [ -n "$SOCKS_HOST" ] && [ -n "$SOCKS_PORT" ]; then',
    '    SOCKS_URL="socks5h://${SOCKS_HOST}:${SOCKS_PORT}"',
    '    export all_proxy="$SOCKS_URL" ALL_PROXY="$SOCKS_URL"',
    '    APPLIED_PROXY="$SOCKS_URL"',
    '  fi',
    '',
    '  if [ -n "$APPLIED_PROXY" ]; then',
    '    if [ -z "${no_proxy:-}${NO_PROXY:-}" ]; then',
    '      export no_proxy="localhost,127.0.0.1,::1" NO_PROXY="localhost,127.0.0.1,::1"',
    '    fi',
    '    printf "[Rail] Using macOS system proxy: %s\\n" "$APPLIED_PROXY"',
    '  fi',
    '}',
    '',
    `printf "\\n=== Rail: Install %s (%s) ===\\n" ${shellSingleQuote(spec.label)} ${shellSingleQuote(spec.binary)}`,
    `printf "Command: %s\\n\\n" ${shellSingleQuote(spec.installCommand)}`,
    'apply_macos_system_proxy',
    '',
    'while true; do',
    `  ${spec.installCommand}`,
    '  INSTALL_EXIT=$?',
    '  if [ "$INSTALL_EXIT" -eq 0 ]; then',
    `    printf "\\n[Rail] %s installation finished. Return to Rail to dispatch your issue.\\n" ${shellSingleQuote(spec.label)}`,
    '    break',
    '  fi',
    `  printf "\\n[Rail] %s installer exited with status %s.\\n" ${shellSingleQuote(spec.label)} "$INSTALL_EXIT"`,
    '  printf "[Enter/r] Retry  [q] Shell only: "',
    '  IFS= read -r retry_choice || retry_choice="q"',
    '  case "$retry_choice" in',
    '    ""|r|R)',
    '      printf "\\n"',
    '      ;;',
    '    *)',
    '      break',
    '      ;;',
    '  esac',
    'done',
    '',
    'exec "${SHELL:-/bin/zsh}" -l',
    ''
  ].join('\n')
}

export function renderWarpLaunchConfigYaml(opts: {
  name: string
  tabTitle: string
  cwd: string
  command: string
}): string {
  const quoteYaml = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  return [
    '---',
    `name: ${quoteYaml(opts.name)}`,
    'windows:',
    '  - tabs:',
    `      - title: ${quoteYaml(opts.tabTitle)}`,
    '        layout:',
    `          cwd: ${quoteYaml(opts.cwd)}`,
    '          commands:',
    `            - exec: ${quoteYaml(opts.command)}`,
    ''
  ].join('\n')
}

export function buildTerminalAppleScript(
  terminal: 'ghostty' | 'iterm2' | 'terminal',
  opts: { cwd: string; command: string }
): string {
  const escapedCmd = escapeAppleScriptString(opts.command)
  const escapedCwd = escapeAppleScriptString(opts.cwd)

  if (terminal === 'ghostty') {
    return [
      'tell application "Ghostty"',
      '  activate',
      '  set cfg to new surface configuration',
      `  set initial working directory of cfg to "${escapedCwd}"`,
      `  set command of cfg to "${escapedCmd}"`,
      '  if (count of windows) > 0 then',
      '    new tab in front window with configuration cfg',
      '  else',
      '    new window with configuration cfg',
      '  end if',
      'end tell'
    ].join('\n')
  }

  if (terminal === 'iterm2') {
    return [
      'tell application "iTerm"',
      '  activate',
      '  if (count of windows) > 0 then',
      '    tell current window',
      '      set newTab to (create tab with default profile)',
      '      tell current session of newTab',
      `        write text "${escapedCmd}"`,
      '      end tell',
      '    end tell',
      '  else',
      '    set newWin to (create window with default profile)',
      '    tell current session of newWin',
      `      write text "${escapedCmd}"`,
      '    end tell',
      '  end if',
      'end tell'
    ].join('\n')
  }

  return [
    'tell application "Terminal"',
    '  activate',
    `  do script "${escapedCmd}"`,
    'end tell'
  ].join('\n')
}
