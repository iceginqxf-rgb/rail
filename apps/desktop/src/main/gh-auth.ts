import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { shellSingleQuote } from '../shared/agent-dispatch'
import type { GhWebLoginStatus } from '../shared/settings-api'

const execFileAsync = promisify(execFile)

export const GH_EXEC_ENV = {
  ...process.env,
  PATH: `${join(homedir(), '.local/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ''}`
}

export const GH_WEB_LOGIN_SCOPES = ['repo', 'project'] as const

// Browser login is the only supported gh auth mutation. Never run `gh auth switch`.
// Do not pass --git-protocol: each account keeps the protocol already configured for the host.
export const GH_WEB_LOGIN_ARGS = [
  'auth', 'login', '--web', '--hostname', 'github.com',
  '--scopes', GH_WEB_LOGIN_SCOPES.join(',')
] as const

function shellToken(value: string): string {
  return /^[A-Za-z0-9_./:=+,-]+$/.test(value) ? value : shellSingleQuote(value)
}

export function buildGhWebLoginInvocation(ghPath = 'gh'): {
  file: string
  args: string[]
  command: string
} {
  if (typeof ghPath !== 'string' || !ghPath || /[\0\r\n]/.test(ghPath)) {
    throw new Error('Invalid gh CLI path')
  }
  const args = [...GH_WEB_LOGIN_ARGS]
  return {
    file: ghPath,
    args,
    command: [ghPath, ...args].map(shellToken).join(' ')
  }
}

export function buildGhWebLoginCommand(ghPath = 'gh'): string {
  return buildGhWebLoginInvocation(ghPath).command
}

export function buildGhWebLoginTerminalCommand(ghPath: string, statusFile: string): string {
  if (typeof statusFile !== 'string' || !statusFile || /[\0\r\n]/.test(statusFile)) {
    throw new Error('Invalid login status path')
  }
  const invocation = buildGhWebLoginCommand(ghPath)
  // Isolate the interrupt trap in a subshell so Ctrl+C handling never leaks into
  // the terminal shell after the login command returns.
  return `(${[
    `__rail_login_status=${shellSingleQuote(statusFile)}`,
    `trap 'printf "%s" "cancelled" > "$__rail_login_status"; exit 130' INT TERM HUP`,
    invocation,
    '__rail_login_rc=$?',
    'if [ "$__rail_login_rc" -eq 0 ]; then printf "%s" "succeeded" > "$__rail_login_status"; ' +
      'else printf "failed:%s" "$__rail_login_rc" > "$__rail_login_status"; fi'
  ].join('; ')})`
}

export function parseGhWebLoginStatus(content: string): GhWebLoginStatus {
  const value = content.trim()
  if (!value) return { status: 'pending' }
  if (value === 'succeeded') return { status: 'succeeded' }
  if (value === 'cancelled') return { status: 'cancelled' }
  const failed = value.match(/^failed:(\d+)$/)
  if (failed) return { status: 'failed', exitCode: Number(failed[1]) }
  return { status: 'failed' }
}

export async function readGhWebLoginStatus(statusFile: string): Promise<GhWebLoginStatus> {
  try {
    return parseGhWebLoginStatus(await readFile(statusFile, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'pending' }
    return { status: 'failed' }
  }
}

export interface DiscoveredGhAccount {
  login: string
  active: boolean
}

export function parseGhAuthStatus(output: string): DiscoveredGhAccount[] {
  const accounts: DiscoveredGhAccount[] = []
  const lines = output.split(/\r?\n/)
  let currentLogin: string | null = null

  for (const line of lines) {
    const accountMatch = line.match(/Logged in to github\.com account\s+([^\s(]+)/i)
    if (accountMatch) {
      currentLogin = accountMatch[1]
      accounts.push({ login: currentLogin, active: false })
      continue
    }
    if (currentLogin && /Active account:\s*true/i.test(line)) {
      const target = accounts.find((a) => a.login === currentLogin)
      if (target) target.active = true
    }
  }

  return accounts
}

// gh auth status validates accounts over the network. Offline views only need
// login names from gh's generated github.com entry, including legacy single-user files.
export function configuredGhLogins(config: string): string[] {
  const names = new Set<string>()
  let github = false
  let users = false
  let fieldIndent = 0
  let loginIndent = 0
  for (const line of config.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    if (!indent) {
      github = line.trim() === 'github.com:'
      fieldIndent = loginIndent = 0
      users = false
    } else if (github) {
      fieldIndent ||= indent
      if (indent === fieldIndent) {
        users = line.trim() === 'users:'
        const login = line.trim().match(/^user:\s*["']?([\w-]+)["']?$/)?.[1]
        if (login) names.add(login)
      } else if (users) {
        loginIndent ||= indent
        const login = line.trim().match(/^["']?([\w-]+)["']?:\s*(?:\{\})?$/)?.[1]
        if (indent === loginIndent && login) names.add(login)
      }
    }
  }
  return [...names]
}

async function offlineAccounts(): Promise<DiscoveredGhAccount[]> {
  const config = process.env.XDG_CONFIG_HOME ||
    (process.platform === 'win32' && process.env.APPDATA) || join(homedir(), '.config')
  const dir = process.env.GH_CONFIG_DIR || join(config, 'gh')
  try {
    const names = configuredGhLogins(await readFile(join(dir, 'hosts.yml'), 'utf8'))
    return names.map(login => ({ login, active: false }))
  } catch {
    return []
  }
}

export async function discoverGhAccounts(offline = false): Promise<DiscoveredGhAccount[]> {
  if (offline) return offlineAccounts()
  try {
    const { stdout, stderr } = await execFileAsync('gh', ['auth', 'status'], {
      env: GH_EXEC_ENV,
      timeout: 8000
    })
    return parseGhAuthStatus(`${stdout}\n${stderr}`)
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string }
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
    const parsed = parseGhAuthStatus(combined)
    if (parsed.length > 0) return parsed
    return []
  }
}

export async function getGhTokenForUser(login: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token', '--user', login], {
      env: GH_EXEC_ENV,
      timeout: 8000
    })
    const token = stdout.trim()
    return token || null
  } catch {
    return null
  }
}
