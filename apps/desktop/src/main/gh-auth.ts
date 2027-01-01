import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const GH_EXEC_ENV = {
  ...process.env,
  RAIL_GH_SHIM_BYPASS: '1',
  PATH: `${join(homedir(), '.local/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ''}`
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
