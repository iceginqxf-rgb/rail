import {
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  accessSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { GhShimStatus } from '../shared/types'

export const RAIL_GH_SHIM_VERSION = 2
export const SHIM_MARKER_START = '# >>> rail-gh-shim >>>'
export const SHIM_MARKER_END = '# <<< rail-gh-shim <<<'
const SHIM_VERSION_HEADER = `# rail-gh-shim-version: ${RAIL_GH_SHIM_VERSION}`

export function getGhShimPaths(homeDir = homedir()): {
  shimDir: string
  shimPath: string
  rcFiles: string[]
  requiredRcFiles: string[]
} {
  const shimDir = join(homeDir, '.rail', 'bin')
  const shimPath = join(shimDir, 'gh')
  const zshenv = join(homeDir, '.zshenv')
  const zshrc = join(homeDir, '.zshrc')
  const zprofile = join(homeDir, '.zprofile')
  const bashrc = join(homeDir, '.bashrc')
  const bashProfile = join(homeDir, '.bash_profile')
  return {
    shimDir,
    shimPath,
    requiredRcFiles: [zshenv, zshrc],
    rcFiles: [zshenv, zshrc, zprofile, bashrc, bashProfile]
  }
}

export function isRailGhShimSupported(): boolean {
  return process.platform !== 'win32'
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function isRailShimFile(filePath: string): boolean {
  try {
    const head = readFileSync(filePath, 'utf8').slice(0, 512)
    return head.includes('rail-gh-shim-version:')
  } catch {
    return false
  }
}

export function resolveRealGhPath(
  extraSearchDirs: string[] = [],
  shimDir = getGhShimPaths().shimDir
): string | null {
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const home = homedir()
  const candidates = [
    ...pathDirs,
    ...extraSearchDirs,
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ]

  let resolvedShimDir: string | null = null
  try {
    if (existsSync(shimDir)) resolvedShimDir = realpathSync(shimDir)
  } catch {
    resolvedShimDir = shimDir
  }

  const seenDirs = new Set<string>()
  for (const dir of candidates) {
    if (!dir) continue
    let normDir = dir
    try {
      if (existsSync(dir)) normDir = realpathSync(dir)
    } catch {
      normDir = dir
    }
    if (seenDirs.has(normDir)) continue
    seenDirs.add(normDir)

    if (normDir === shimDir || (resolvedShimDir && normDir === resolvedShimDir)) {
      continue
    }

    const binPath = join(dir, 'gh')
    if (!existsSync(binPath) || !isExecutableFile(binPath)) continue
    if (isRailShimFile(binPath)) continue
    return binPath
  }

  return null
}

export function upsertShellRcBlock(content: string): string {
  const block = [
    SHIM_MARKER_START,
    'export PATH="$HOME/.rail/bin:$PATH"',
    SHIM_MARKER_END
  ].join('\n')

  const blockRegex = new RegExp(
    `${escapeRegExp(SHIM_MARKER_START)}[\\s\\S]*?${escapeRegExp(SHIM_MARKER_END)}\\n?`,
    'm'
  )

  if (blockRegex.test(content)) {
    return content.replace(blockRegex, `${block}\n`)
  }

  if (!content.trim()) {
    return `${block}\n`
  }

  const trimmedRight = content.replace(/\s+$/, '')
  return `${trimmedRight}\n\n${block}\n`
}

export function removeShellRcBlock(content: string): string {
  const blockRegex = new RegExp(
    `\\n?${escapeRegExp(SHIM_MARKER_START)}[\\s\\S]*?${escapeRegExp(SHIM_MARKER_END)}\\n?`,
    'gm'
  )
  const stripped = content.replace(blockRegex, '\n').replace(/\n{3,}/g, '\n\n')
  return stripped.trim() ? `${stripped.replace(/\s+$/, '')}\n` : ''
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeSingleQuotedShell(value: string): string {
  return value.replace(/'/g, "'\\''")
}

export function renderGhShimScript(realGhFallback: string): string {
  const escapedFallback = escapeSingleQuotedShell(realGhFallback)
  return `#!/bin/bash
${SHIM_VERSION_HEADER}
set -u

RAIL_REAL_GH_FALLBACK='${escapedFallback}'

resolve_real_gh() {
  local self_dir=""
  if command -v dirname >/dev/null 2>&1; then
    self_dir="$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)"
  fi
  local IFS=':'
  local dir
  for dir in $PATH; do
    [ -z "$dir" ] && continue
    local phys_dir="$dir"
    if [ -d "$dir" ]; then
      phys_dir="$(cd "$dir" 2>/dev/null && pwd -P)"
    fi
    if [ -n "$self_dir" ] && [ "$phys_dir" = "$self_dir" ]; then
      continue
    fi
    if [ -x "$dir/gh" ] && [ ! -d "$dir/gh" ]; then
      if ! grep -q "rail-gh-shim-version:" "$dir/gh" 2>/dev/null; then
        printf '%s' "$dir/gh"
        return 0
      fi
    fi
  done
  if [ -n "$RAIL_REAL_GH_FALLBACK" ] && [ -x "$RAIL_REAL_GH_FALLBACK" ]; then
    printf '%s' "$RAIL_REAL_GH_FALLBACK"
    return 0
  fi
  return 1
}

REAL_GH="$(resolve_real_gh)"
if [ -z "$REAL_GH" ]; then
  echo "rail-gh-shim: unable to locate real gh CLI" >&2
  exit 127
fi

if [ "\${RAIL_GH_SHIM_BYPASS:-}" = "1" ]; then
  exec "$REAL_GH" "$@"
fi

# Extract the first two positional subcommands cleanly (skipping -R/--repo values and flags).
cmd1=""
cmd2=""
skip_next=0
for arg in "$@"; do
  if [ "$skip_next" -eq 1 ]; then
    skip_next=0
    continue
  fi
  case "$arg" in
    --)
      break
      ;;
    -R|--repo|-h|--hostname|--jq|-q|--template|-t)
      skip_next=1
      continue
      ;;
    -*)
      continue
      ;;
    *)
      if [ -z "$cmd1" ]; then
        cmd1="$arg"
      elif [ -z "$cmd2" ]; then
        cmd2="$arg"
        break
      fi
      ;;
  esac
done

# Completion hints contain only an operation kind, a GitHub repo slug and
# an optional issue number. The original command output is never captured.
github_repo_slug() {
  local value="$1"
  case "$value" in
    https://github.com/*) value="\${value#https://github.com/}" ;;
    git@github.com:*) value="\${value#git@github.com:}" ;;
    ssh://git@github.com/*) value="\${value#ssh://git@github.com/}" ;;
    github.com/*) value="\${value#github.com/}" ;;
  esac
  value="\${value%/}"
  value="\${value%.git}"
  if [[ "$value" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    printf '%s' "$value"
  fi
}

emit_refresh_hint() (
  local kind="" repo="" target="" target_repo="" normalized="" number="-"
  local position=0 flag="" argument explicit=""
  case "$cmd1:$cmd2" in
    issue:create|issue:comment|issue:edit|issue:close|issue:reopen|issue:delete) kind="issue" ;;
    pr:merge) kind="pr-merge" ;;
    pr:create|pr:comment|pr:edit|pr:close|pr:reopen|pr:ready|pr:review|pr:update-branch) kind="pr" ;;
    *) return ;;
  esac
  for argument in "$@"; do
    if [ -n "$flag" ]; then
      if [ "$flag" = "repo" ]; then explicit="$argument"; fi
      flag=""
      continue
    fi
    case "$argument" in
      --) break ;;
      --help|-h|--web|-w|--dry-run|--hostname|--hostname=*) return ;;
      --auto|--disable-auto)
        if [ "$kind" = "pr-merge" ]; then kind="pr"; fi
        ;;
      -R|--repo) flag="repo" ;;
      --repo=*) explicit="\${argument#--repo=}" ;;
      -R?*) explicit="\${argument#-R}" ;;
      -b|--body|-F|--body-file|-t|--title|-a|--assignee|-l|--label|-m|--milestone|-p|--project|--reason|--comment|-c|-B|--base|-H|--head|--author-email|--subject|--match-head-commit)
        flag="value" ;;
      -*) ;;
      *)
        position=$((position + 1))
        if [ "$position" -eq 3 ]; then target="$argument"; fi
        ;;
    esac
  done

  if [[ "$target" =~ ^https://github[.]com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/(issues|pull)/([0-9]{1,10})/?$ ]]; then
    target_repo="\${BASH_REMATCH[1]}"
    number="\${BASH_REMATCH[3]}"
  elif [[ "$target" =~ ^[0-9]{1,10}$ ]]; then
    number="$target"
  fi
  if [ "$kind" = "issue" ] && [ "$cmd2" != "create" ] && [ "$number" = "-" ]; then return; fi
  if [ -n "$explicit" ]; then
    repo="$(github_repo_slug "$explicit")"
    if [ -n "$target_repo" ]; then
      [ "$(printf '%s' "$repo" | LC_ALL=C tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$target_repo" | LC_ALL=C tr '[:upper:]' '[:lower:]')" ] || return
    fi
  elif [ -n "$target_repo" ]; then
    repo="$target_repo"
  elif [ -n "\${GH_REPO:-}" ]; then
    repo="$(github_repo_slug "$GH_REPO")"
  else
    # An unqualified gh command in a clone with several remotes may use
    # a configured default other than origin. Do not guess in that case.
    if [ -n "\${GH_HOST:-}" ] && [ "$GH_HOST" != "github.com" ]; then return; fi
    local remote
    remote="$(git remote 2>/dev/null)" || return
    if ! [[ "$remote" =~ ^[A-Za-z0-9_.-]+$ ]]; then return; fi
    normalized="$(git config --get "remote.$remote.url" 2>/dev/null)" || return
    case "$normalized" in
      https://github.com/*|git@github.com:*|ssh://git@github.com/*) repo="$(github_repo_slug "$normalized")" ;;
      *) return ;;
    esac
  fi
  [ -n "$repo" ] || return
  umask 077
  local directory="$HOME/.rail/refresh-hints"
  mkdir -p "$directory" || return
  [ ! -L "$directory" ] || return
  local temp
  temp="$(mktemp "$directory/.hint.XXXXXX")" || return
  if printf '%s\t%s\t%s\n' "$kind" "$repo" "$number" > "$temp"; then
    mv -f "$temp" "$directory/hint-\${temp##*.}" || rm -f "$temp"
  else
    rm -f "$temp"
  fi
)

run_gh_and_hint() {
  "$REAL_GH" "$@"
  local result=$?
  if [ "$result" -eq 0 ]; then emit_refresh_hint "$@" >/dev/null 2>&1 || true; fi
  return "$result"
}

STATUS=""
TARGET_MODE=""
case "$cmd1:$cmd2" in
  issue:create|issue:comment|issue:edit)
    STATUS="running"
    TARGET_MODE="body"
    ;;
  pr:create|pr:comment|pr:edit)
    STATUS="review"
    TARGET_MODE="body"
    ;;
  issue:close)
    STATUS="done"
    TARGET_MODE="comment"
    ;;
  pr:merge|pr:close|pr:reopen|pr:ready|pr:review|pr:update-branch|issue:reopen|issue:delete)
    run_gh_and_hint "$@"
    exit $?
    ;;
  *)
    exec "$REAL_GH" "$@"
    ;;
esac

match_ancestor_line() {
  local raw="$1"
  local low
  low="$(printf '%s' "$raw" | LC_ALL=C tr '[:upper:]' '[:lower:]')"
  local first_tok="\${low%% *}"
  local base_comm=""
  if [ -n "$first_tok" ]; then
    base_comm="$(basename "$first_tok" 2>/dev/null)"
  fi

  case "$low" in
    *"/factory.app/"*|*"/.factory/"*)
      printf 'factory'; return 0 ;;
    *"/hermes.app/"*|*"/.hermes/"*)
      printf 'hermes'; return 0 ;;
    *"/antigravity.app/"*|*"/.gemini/antigravity/"*)
      printf 'antigravity'; return 0 ;;
    *"/claude.app/"*|*"/@anthropic-ai/claude-code"*)
      printf 'claude'; return 0 ;;
    *"/codexcli.app/"*|*"codex framework"*|*"/.codex/"*)
      printf 'codex'; return 0 ;;
    *"/cursor.app/"*)
      printf 'cursor'; return 0 ;;
    *"/devin.app/"*)
      printf 'devin'; return 0 ;;
    *"/windsurf.app/"*)
      printf 'windsurf'; return 0 ;;
    *"/@sourcegraph/amp"*)
      printf 'amp'; return 0 ;;
    *"/.opencode/"*)
      printf 'opencode'; return 0 ;;
    *"/@google/gemini-cli"*)
      printf 'gemini'; return 0 ;;
    *"/.config/goose/"*)
      printf 'goose'; return 0 ;;
  esac

  case "$base_comm" in
    droid|factory-droid|factory) printf 'factory'; return 0 ;;
    hermes|hermes-agent) printf 'hermes'; return 0 ;;
    antigravity) printf 'antigravity'; return 0 ;;
    claude|claude-code) printf 'claude'; return 0 ;;
    codex) printf 'codex'; return 0 ;;
    cursor|cursor-agent) printf 'cursor'; return 0 ;;
    devin) printf 'devin'; return 0 ;;
    windsurf) printf 'windsurf'; return 0 ;;
    amp) printf 'amp'; return 0 ;;
    opencode) printf 'opencode'; return 0 ;;
    gemini) printf 'gemini'; return 0 ;;
    goose) printf 'goose'; return 0 ;;
  esac

  return 1
}

PROVIDER=""
SESSION_ID=""

detect_agent() {
  if [ -n "\${RAIL_AGENT_PROVIDER:-}" ]; then
    PROVIDER="$(printf '%s' "$RAIL_AGENT_PROVIDER" | LC_ALL=C tr '[:upper:]' '[:lower:]' | LC_ALL=C tr -cd 'a-z0-9_-')"
    SESSION_ID="\${RAIL_AGENT_SESSION:-}"
    [ -n "$PROVIDER" ] && return 0
  fi

  if [ -n "\${FACTORY_SESSION_ID:-}" ] || [ -n "\${FACTORY_DROID:-}" ] || [ -n "\${DROID_SESSION_ID:-}" ]; then
    PROVIDER="factory"
    SESSION_ID="\${FACTORY_SESSION_ID:-\${DROID_SESSION_ID:-}}"
    return 0
  fi
  if [ -n "\${HERMES_SESSION_ID:-}" ] || [ -n "\${HERMES_PROFILE:-}" ] || [ -n "\${HERMES_AGENT:-}" ]; then
    PROVIDER="hermes"
    SESSION_ID="\${HERMES_SESSION_ID:-}"
    return 0
  fi
  if [ -n "\${CLAUDECODE:-}" ] || [ -n "\${CLAUDE_CODE_ENTRYPOINT:-}" ] || [ -n "\${CLAUDE_CODE_SESSION_ID:-}" ]; then
    PROVIDER="claude"
    SESSION_ID="\${CLAUDE_CODE_SESSION_ID:-}"
    return 0
  fi
  if [ -n "\${CODEX_THREAD_ID:-}" ] || [ -n "\${CODEX_SANDBOX:-}" ] || [ -n "\${CODEX_CI:-}" ]; then
    PROVIDER="codex"
    SESSION_ID="\${CODEX_THREAD_ID:-}"
    return 0
  fi
  if [ -n "\${ANTIGRAVITY_AGENT:-}" ] || [ -n "\${ANTIGRAVITY_CLI_ALIAS:-}" ] || [ -n "\${ANTIGRAVITY_EDITOR_APP_ROOT:-}" ]; then
    PROVIDER="antigravity"
    return 0
  fi
  if [ -n "\${AMP_THREAD_ID:-}" ] || [ -n "\${AMP_CURRENT_THREAD_ID:-}" ]; then
    PROVIDER="amp"
    SESSION_ID="\${AMP_THREAD_ID:-\${AMP_CURRENT_THREAD_ID:-}}"
    return 0
  fi
  if [ -n "\${CURSOR_AGENT:-}" ] || [ -n "\${CURSOR_TRACE_ID:-}" ]; then
    PROVIDER="cursor"
    return 0
  fi
  if [ -n "\${DEVIN_SESSION_ID:-}" ]; then
    PROVIDER="devin"
    SESSION_ID="\${DEVIN_SESSION_ID:-}"
    return 0
  fi
  if [ -n "\${WINDSURF_SESSION_ID:-}" ] || [ -n "\${CODEIUM_EDITOR_APP_ROOT:-}" ]; then
    PROVIDER="windsurf"
    SESSION_ID="\${WINDSURF_SESSION_ID:-}"
    return 0
  fi
  if [ -n "\${OPENCODE_SESSION_ID:-}" ] || [ -n "\${OPENCODE:-}" ]; then
    PROVIDER="opencode"
    SESSION_ID="\${OPENCODE_SESSION_ID:-}"
    return 0
  fi
  if [ -n "\${GEMINI_CLI:-}" ] || [ -n "\${GEMINI_CLI_VERSION:-}" ]; then
    PROVIDER="gemini"
    return 0
  fi
  if [ -n "\${GOOSE_SESSION_ID:-}" ]; then
    PROVIDER="goose"
    SESSION_ID="\${GOOSE_SESSION_ID:-}"
    return 0
  fi

  if [ -n "\${RAIL_GH_SHIM_TEST_ANCESTORS:-}" ]; then
    local test_line
    while IFS= read -r test_line; do
      [ -z "$test_line" ] && continue
      local matched=""
      matched="$(match_ancestor_line "$test_line")" || true
      if [ -n "$matched" ]; then
        PROVIDER="$matched"
        return 0
      fi
    done <<< "$RAIL_GH_SHIM_TEST_ANCESTORS"
    return 1
  fi

  local pid="$$"
  local steps=0
  while [ -n "$pid" ] && [ "$pid" -gt 1 ] && [ "$steps" -lt 24 ]; do
    local ppid_val=""
    local comm_val=""
    local args_val=""
    ppid_val="$(ps -o ppid= -p "$pid" 2>/dev/null | LC_ALL=C tr -d ' \\t\\n\\r')"
    comm_val="$(ps -o comm= -p "$pid" 2>/dev/null)"
    args_val="$(ps -o args= -p "$pid" 2>/dev/null)"
    local matched=""
    if [ -n "$comm_val" ]; then
      matched="$(match_ancestor_line "$comm_val")" || true
    fi
    if [ -z "$matched" ] && [ -n "$args_val" ]; then
      matched="$(match_ancestor_line "$args_val")" || true
    fi
    if [ -n "$matched" ]; then
      PROVIDER="$matched"
      return 0
    fi
    [ -z "$ppid_val" ] && break
    [ "$ppid_val" = "$pid" ] && break
    pid="$ppid_val"
    steps=$((steps + 1))
  done

  return 1
}

if ! detect_agent || [ -z "$PROVIDER" ]; then
  run_gh_and_hint "$@"
  exit $?
fi

SESSION_ID="$(printf '%s' "$SESSION_ID" | LC_ALL=C tr -cd 'A-Za-z0-9_.:-')"
if [ -n "$SESSION_ID" ]; then
  MARKER="<!-- rail:agent {\\"provider\\":\\"\${PROVIDER}\\",\\"status\\":\\"\${STATUS}\\",\\"session\\":\\"\${SESSION_ID}\\"} -->"
else
  MARKER="<!-- rail:agent {\\"provider\\":\\"\${PROVIDER}\\",\\"status\\":\\"\${STATUS}\\"} -->"
fi

append_marker_text() {
  local txt="$1"
  case "$txt" in
    *"rail:agent"*)
      printf '%s' "$txt"
      ;;
    "")
      printf '%s' "$MARKER"
      ;;
    *)
      printf '%s\\n\\n%s' "$txt" "$MARKER"
      ;;
  esac
}

TMP_FILES=()
cleanup_tmp() {
  if [ "\${#TMP_FILES[@]}" -gt 0 ]; then
    rm -f "\${TMP_FILES[@]}" 2>/dev/null || true
  fi
}

populate_tmp_body_file() {
  local src="$1"
  local tmp="$2"
  if [ "$src" = "-" ]; then
    cat > "$tmp"
  elif [ -r "$src" ]; then
    cp "$src" "$tmp"
  else
    : > "$tmp"
  fi
  if ! grep -qi "rail:agent" "$tmp" 2>/dev/null; then
    printf '\\n\\n%s\\n' "$MARKER" >> "$tmp"
  fi
}

NEW_ARGS=()
MODIFIED=0
ENDED_OPTS=0
ARGS=("$@")
TOTAL=\${#ARGS[@]}
idx=0

while [ "$idx" -lt "$TOTAL" ]; do
  arg="\${ARGS[$idx]}"
  if [ "$ENDED_OPTS" -eq 1 ]; then
    NEW_ARGS+=("$arg")
    idx=$((idx + 1))
    continue
  fi

  if [ "$arg" = "--" ]; then
    ENDED_OPTS=1
    NEW_ARGS+=("$arg")
    idx=$((idx + 1))
    continue
  fi

  if [ "$TARGET_MODE" = "body" ]; then
    case "$arg" in
      --body|-b)
        NEW_ARGS+=("$arg")
        if [ $((idx + 1)) -lt "$TOTAL" ]; then
          next_val="\${ARGS[$((idx + 1))]}"
          NEW_ARGS+=("$(append_marker_text "$next_val")")
          MODIFIED=1
          idx=$((idx + 2))
          continue
        fi
        ;;
      --body=*|-b=*)
        prefix="\${arg%%=*}="
        val="\${arg#*=}"
        NEW_ARGS+=("\${prefix}$(append_marker_text "$val")")
        MODIFIED=1
        idx=$((idx + 1))
        continue
        ;;
      --body-file|-F)
        NEW_ARGS+=("$arg")
        if [ $((idx + 1)) -lt "$TOTAL" ]; then
          src_path="\${ARGS[$((idx + 1))]}"
          tmp_path="$(mktemp "\${TMPDIR:-/tmp}/rail-gh-body.XXXXXX")" || tmp_path=""
          if [ -n "$tmp_path" ]; then
            TMP_FILES+=("$tmp_path")
            populate_tmp_body_file "$src_path" "$tmp_path"
            NEW_ARGS+=("$tmp_path")
            MODIFIED=1
          else
            NEW_ARGS+=("$src_path")
          fi
          idx=$((idx + 2))
          continue
        fi
        ;;
      --body-file=*|-F=*)
        prefix="\${arg%%=*}="
        src_path="\${arg#*=}"
        tmp_path="$(mktemp "\${TMPDIR:-/tmp}/rail-gh-body.XXXXXX")" || tmp_path=""
        if [ -n "$tmp_path" ]; then
          TMP_FILES+=("$tmp_path")
          populate_tmp_body_file "$src_path" "$tmp_path"
          NEW_ARGS+=("\${prefix}\${tmp_path}")
          MODIFIED=1
        else
          NEW_ARGS+=("$arg")
        fi
        idx=$((idx + 1))
        continue
        ;;
    esac
  elif [ "$TARGET_MODE" = "comment" ]; then
    case "$arg" in
      --comment|-c)
        NEW_ARGS+=("$arg")
        if [ $((idx + 1)) -lt "$TOTAL" ]; then
          next_val="\${ARGS[$((idx + 1))]}"
          NEW_ARGS+=("$(append_marker_text "$next_val")")
          MODIFIED=1
          idx=$((idx + 2))
          continue
        fi
        ;;
      --comment=*|-c=*)
        prefix="\${arg%%=*}="
        val="\${arg#*=}"
        NEW_ARGS+=("\${prefix}$(append_marker_text "$val")")
        MODIFIED=1
        idx=$((idx + 1))
        continue
        ;;
    esac
  fi

  NEW_ARGS+=("$arg")
  idx=$((idx + 1))
done

if [ "$MODIFIED" -eq 0 ]; then
  cleanup_tmp
  run_gh_and_hint "$@"
  exit $?
fi

if [ "\${#TMP_FILES[@]}" -gt 0 ]; then
  trap cleanup_tmp EXIT INT TERM
  run_gh_and_hint "\${NEW_ARGS[@]}"
  rc=$?
  cleanup_tmp
  exit "$rc"
fi

run_gh_and_hint "\${NEW_ARGS[@]}"
exit $?
`
}

export function getGhShimStatus(homeDir = homedir()): GhShimStatus {
  const supported = isRailGhShimSupported()
  const { shimPath, shimDir, requiredRcFiles, rcFiles } = getGhShimPaths(homeDir)
  const realGhPath = supported ? resolveRealGhPath([], shimDir) : null

  if (!supported) {
    return {
      supported: false,
      installed: false,
      upToDate: false,
      shimPath,
      realGhPath: null,
      shellConfigured: false,
      configuredFiles: []
    }
  }

  let installed = false
  let upToDate = false
  if (existsSync(shimPath) && isExecutableFile(shimPath)) {
    try {
      const content = readFileSync(shimPath, 'utf8')
      installed = content.includes('rail-gh-shim-version:')
      upToDate =
        content.includes(SHIM_VERSION_HEADER) &&
        (!realGhPath || content.includes(escapeSingleQuotedShell(realGhPath)))
    } catch {
      installed = false
      upToDate = false
    }
  }

  const configuredFiles: string[] = []
  for (const rc of rcFiles) {
    if (!existsSync(rc)) continue
    try {
      const content = readFileSync(rc, 'utf8')
      if (content.includes(SHIM_MARKER_START) && content.includes(SHIM_MARKER_END)) {
        configuredFiles.push(rc)
      }
    } catch {
      // ignore unreadable rc file
    }
  }

  const shellConfigured = requiredRcFiles.every((rc) => configuredFiles.includes(rc))

  return {
    supported: true,
    installed,
    upToDate,
    shimPath,
    realGhPath,
    shellConfigured,
    configuredFiles
  }
}

export function updateInstalledGhShim(homeDir = homedir()): void {
  if (!isRailGhShimSupported()) return
  const { shimDir, shimPath } = getGhShimPaths(homeDir)
  const temporary = join(shimDir, `.gh-${randomUUID()}`)
  try {
    if (!lstatSync(shimDir).isDirectory() || !lstatSync(shimPath).isFile()) return
    const current = readFileSync(shimPath, 'utf8')
    if (!current.startsWith('#!/bin/bash\n# rail-gh-shim-version: 1\n')) return
    const realGhPath = resolveRealGhPath([], shimDir)
    if (!realGhPath) return
    writeFileSync(temporary, renderGhShimScript(realGhPath), { encoding: 'utf8', mode: 0o755, flag: 'wx' })
    try {
      renameSync(temporary, shimPath)
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary)
    }
  } catch {
    // An unavailable or user-managed shim does not prevent cached use of Rail.
  }
}

export function installGhShim(homeDir = homedir()): GhShimStatus {
  const supported = isRailGhShimSupported()
  const { shimDir, shimPath, requiredRcFiles, rcFiles } = getGhShimPaths(homeDir)
  if (!supported) {
    return getGhShimStatus(homeDir)
  }

  const realGhPath = resolveRealGhPath([], shimDir)
  if (!realGhPath) {
    return {
      ...getGhShimStatus(homeDir),
      error: 'GitHub CLI (gh) was not found in PATH'
    }
  }

  try {
    mkdirSync(dirname(shimPath), { recursive: true })
    writeFileSync(shimPath, renderGhShimScript(realGhPath), { encoding: 'utf8', mode: 0o755 })
    chmodSync(shimPath, 0o755)

    for (const rc of rcFiles) {
      const isRequired = requiredRcFiles.includes(rc)
      if (!existsSync(rc) && !isRequired) continue
      const existing = existsSync(rc) ? readFileSync(rc, 'utf8') : ''
      const updated = upsertShellRcBlock(existing)
      if (updated !== existing || !existsSync(rc)) {
        writeFileSync(rc, updated, 'utf8')
      }
    }

    return getGhShimStatus(homeDir)
  } catch (err) {
    return {
      ...getGhShimStatus(homeDir),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export function uninstallGhShim(homeDir = homedir()): GhShimStatus {
  const { shimPath, rcFiles } = getGhShimPaths(homeDir)
  try {
    if (existsSync(shimPath) && isRailShimFile(shimPath)) {
      unlinkSync(shimPath)
    }
    for (const rc of rcFiles) {
      if (!existsSync(rc)) continue
      const existing = readFileSync(rc, 'utf8')
      if (!existing.includes(SHIM_MARKER_START)) continue
      const updated = removeShellRcBlock(existing)
      writeFileSync(rc, updated, 'utf8')
    }
    return getGhShimStatus(homeDir)
  } catch (err) {
    return {
      ...getGhShimStatus(homeDir),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
