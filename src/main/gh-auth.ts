import { execFile } from 'node:child_process'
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

export async function discoverGhAccounts(): Promise<DiscoveredGhAccount[]> {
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
