import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { DATA_DIR, isDisallowedWorkspaceRoot } from '@rail/core/data-dir'
import { parseGitHubRepoFromRemoteUrl } from '../shared/agent-dispatch'
import type { PathRecovery, ProjectDirectory } from '../shared/types'

const run = promisify(execFile)

export function projectRoot(path: string): string {
  if (typeof path !== 'string' || !isAbsolute(path) || isDisallowedWorkspaceRoot(path)) {
    throw new Error('Invalid workspace root')
  }
  const root = realpathSync.native(path)
  const data = lstatSync(join(root, DATA_DIR), { throwIfNoEntry: false })
  if (!statSync(root).isDirectory() || (data && !data.isDirectory()) ||
      root.split(sep).includes(DATA_DIR)) throw new Error('Invalid Workstream directory')
  return root
}

export function localState(root: string): { title?: string; workspaceRoot?: string } | undefined {
  try {
    const file = join(root, DATA_DIR, 'state.json')
    if (!lstatSync(file).isFile()) return
    const state = JSON.parse(readFileSync(file, 'utf8'))
    if (state && typeof state === 'object' && !Array.isArray(state) && state.initialized !== false) return state
  } catch {
    // A new checkout or an incomplete write is not a known project yet.
  }
}

export function registryDirs(home = homedir(), env = process.env): string[] {
  const base = join(home, '.config', 'harness-workstream')
  const dirs = [
    env.WORKSTREAM_DATA_DIR, env.PLUGIN_DATA, env.CLAUDE_PLUGIN_DATA, env.CODEX_PLUGIN_DATA,
    join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream'),
    join(base, 'codex'), join(base, 'grok-bot'), join(base, 'claude-code'), join(base, 'antigravity')
  ]
  for (const root of [env.CLAUDE_CONFIG_DIR || join(home, '.claude'), env.CODEX_HOME || join(home, '.codex')]) {
    const data = join(root, 'plugins', 'data')
    try {
      for (const name of readdirSync(data)) {
        if (/^harness-workstream(?:$|[-@])/.test(name)) dirs.push(join(data, name))
      }
    } catch { /* optional host */ }
  }
  return [...new Set(dirs.filter((d): d is string => !!d && isAbsolute(d)))]
}

// Read the shared registry format without opening stores or enumerating tasks and runs.
export function knownRoots(dirs: string[]): Map<string, string> {
  const roots = new Map<string, string>()
  for (const dir of dirs) {
    try {
      const file = join(dir, 'projects.json')
      if (!lstatSync(file).isFile()) continue
      const records = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(records)) continue
      for (const record of records) {
        const path = record?.workspaceRoot
        if (typeof path !== 'string' || !isAbsolute(path) || isDisallowedWorkspaceRoot(path) ||
            path.split(sep).includes(DATA_DIR)) continue
        roots.set(path, typeof record.title === 'string' && record.title.trim() || basename(path))
      }
    } catch { /* skip missing or corrupt registries independently */ }
  }
  return roots
}

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', root, ...args], { timeout: 3000 })
  return stdout.trim()
}

export async function inspectDirectory(path: string): Promise<ProjectDirectory> {
  const root = projectRoot(path)
  const dotGit = lstatSync(join(root, '.git'), { throwIfNoEntry: false })
  let repo: string | null = null
  if (dotGit) {
    if (!dotGit.isDirectory() || await git(root, 'symbolic-ref', '--short', 'HEAD') !== 'main') {
      throw new Error('Expected main checkout')
    }
    const origin = await git(root, 'remote', 'get-url', 'origin').catch(() => '')
    if (/^(?:git@github\.com:|(?:https|ssh):\/\/(?:git@)?github\.com\/)/i.test(origin)) {
      repo = parseGitHubRepoFromRemoteUrl(origin)
    }
  } else if (await git(root, 'rev-parse', '--show-toplevel').catch(() => '')) {
    throw new Error('Expected repository root')
  }
  return { root, name: basename(root), repo }
}

// Only inspect known roots and direct siblings. Never walk a user's entire disk.
export async function recoveryCandidates(
  missing: Omit<PathRecovery, 'candidates'>, known: string[]
): Promise<string[]> {
  const parent = dirname(missing.path)
  const paths = new Set(known)
  try {
    if (!isDisallowedWorkspaceRoot(parent)) {
      for (const entry of readdirSync(parent, { withFileTypes: true }).slice(0, 256)) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) paths.add(join(parent, entry.name))
      }
    }
  } catch { /* disconnected volume */ }
  const matches = new Set<string>()
  for (const path of paths) {
    try {
      const root = projectRoot(path)
      if (missing.repo) {
        if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()) continue
        if ((await inspectDirectory(root)).repo !== missing.repo) continue
      } else {
        const state = localState(root)
        if (!state || (state.workspaceRoot !== missing.path && state.title !== missing.name &&
            basename(root) !== basename(missing.path))) continue
        await inspectDirectory(root)
      }
      matches.add(root)
    } catch { /* candidate vanished or is not a primary checkout */ }
    if (matches.size >= 5) break
  }
  return [...matches]
}
