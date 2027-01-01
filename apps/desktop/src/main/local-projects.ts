import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { inferRecordTaskSource, inferStateTaskSource } from '@rail/core/storage'
import type { GitHubProjectConfig, TaskSource } from '@rail/core/types'
import { DATA_DIR, isDisallowedWorkspaceRoot } from '@rail/core/data-dir'
import { parseGitHubRemote } from '@rail/core/github/github-sync'
import { matchesBoard } from '../shared/project-navigation'
import type { LocalBoard, PathRecovery, ProjectDirectory, RailProject } from '../shared/types'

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

interface LocalState {
  description?: string
  hasNativeSource?: boolean
  title?: string
  workspaceRoot?: string
  taskSource?: TaskSource
  githubProject?: GitHubProjectConfig
  rail?: GitHubProjectConfig
}

export function localState(root: string): LocalState | undefined {
  try {
    const file = join(root, DATA_DIR, 'state.json')
    if (!lstatSync(file).isFile()) return
    const state = JSON.parse(readFileSync(file, 'utf8'))
    if (state && typeof state === 'object' && !Array.isArray(state) && state.initialized !== false) return state
  } catch {
    // A new checkout or an incomplete write is not a known project yet.
  }
}

export function boardIdentity(state: LocalState, fallbackRepo?: string): LocalBoard | undefined {
  const config = state.githubProject ?? state.rail
  if (!config) return
  const { projectId, projectNumber, owner, repo } = config
  const fullName = owner && repo ? `${owner}/${repo}` : config.previousRepo || fallbackRepo
  const id = typeof projectId === 'string' ? projectId.trim() : ''
  const number = projectNumber ?? 0
  if ((!number && !id) || !Number.isSafeInteger(number) || number < 0) return
  // An active legacy host stores its board login in owner. A historical repository alone
  // (including previousRepo, origin or a task's issue) is not evidence of board ownership.
  const projectOwner = config.projectOwner?.trim() || (config.enabled || !repo ? owner?.trim() : undefined)
  if (!fullName) return { id, number, repo: '', owner: projectOwner }
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) return
  return {
    id, number, repo: fullName,
    owner: projectOwner
  }
}

export function taskRecord(root: string, id: string) {
  if (!/^[\w.-]+$/.test(id) || id === '..' || id === '.') return
  try {
    const tasks = join(root, DATA_DIR, 'tasks')
    const dir = join(tasks, id)
    const path = join(dir, 'task.json')
    if (!lstatSync(tasks).isDirectory() || !lstatSync(dir).isDirectory() || !lstatSync(path).isFile()) return
    return JSON.parse(readFileSync(path, 'utf8')) as {
      taskSource?: TaskSource; githubIssue?: { owner?: string; repo?: string }
    }
  } catch { return }
}

export function localSources(root: string, fallbackRepo?: string) {
  const state = localState(root)
  const githubProject = state?.githubProject ?? state?.rail
  const current = inferStateTaskSource({ ...state, githubProject })
  let native = !!state && (current === 'native' || state.hasNativeSource === true)
  let github = !!state && current === 'github_project'
  let issueRepo: string | undefined
  const tasks = join(root, DATA_DIR, 'tasks')
  if (lstatSync(tasks, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(tasks, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const task = taskRecord(root, entry.name)
      if (!task) continue
      if (inferRecordTaskSource(task, current) === 'native') native = true
      else {
        github = true
        const issue = task.githubIssue
        if (issue?.owner && issue.repo) issueRepo ??= `${issue.owner}/${issue.repo}`
      }
    }
  }
  // An imported card can belong to any repository on a numbered host board.
  const configured = state && boardIdentity(state)
  const binding = configured?.repo || configured?.id || configured?.owner
    ? configured : state && boardIdentity(state, fallbackRepo || issueRepo)
  const repo = githubProject?.owner && githubProject.repo
    ? `${githubProject.owner}/${githubProject.repo}` : githubProject?.previousRepo || issueRepo || fallbackRepo
  const hostBoard = binding ?? (github || githubProject?.projectId || githubProject?.projectNumber
    ? { id: githubProject?.projectId || '', number: githubProject?.projectNumber || 0, repo: repo ?? '',
        owner: githubProject?.projectOwner }
    : undefined)
  const active = state && current === 'github_project' && githubProject?.enabled === true && githubProject.owner
    ? configured : undefined
  return { native, hostBoard, active, current, state }
}

// A checkout path alone grants no authority to refresh other boards cached for its repository.
export function hasLocalBinding(project: RailProject, paths: Record<string, string>): boolean {
  const repo = project.defaultRepoNameWithOwner?.toLowerCase()
  if (!repo || !paths[repo]) return false
  try {
    const state = localState(projectRoot(paths[repo]))
    const config = state?.githubProject ?? state?.rail
    if (!state || !config?.enabled || !config.owner || !config.repo || inferStateTaskSource({ ...state, githubProject: config }) !== 'github_project') return false
    const board = boardIdentity(state)
    return !!board && matchesBoard(project, board)
  } catch { return false }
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

export function readWorkspaceState(root: string): LocalState | undefined {
  if (!lstatSync(join(root, DATA_DIR, 'state.json'), { throwIfNoEntry: false })) return
  const state = localState(root)
  if (!state) throw new Error('Unreadable Workstream state')
  return state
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
    const remote = parseGitHubRemote(origin)
    if (remote) repo = `${remote.owner}/${remote.repo}`.toLowerCase()
  } else if (await git(root, 'rev-parse', '--show-toplevel').catch(() => '')) {
    throw new Error('Expected repository root')
  }
  const state = readWorkspaceState(root)
  const binding = state && boardIdentity(state, repo ?? undefined)
  const name = typeof state?.title === 'string' && state.title.trim() || basename(root)
  return { root, name, repo: repo || binding?.repo.toLowerCase() || null, binding, initialized: !!state,
    description: typeof state?.description === 'string' ? state.description : undefined }
}

type RecoveryBoard = LocalBoard & { fromCache?: boolean; originalRoot?: string }

// A fresh clone can be initialized from the old identity. Never replace a different existing binding.
export function recoveryBindingMatches(directory: ProjectDirectory, saved?: RecoveryBoard): boolean {
  if (!saved) return true
  const candidate = directory.binding
  if (saved.originalRoot && (candidate?.id || candidate?.owner ||
      localState(directory.root)?.workspaceRoot !== saved.originalRoot)) return false
  if (!directory.initialized) return true
  if (!candidate) return false
  // A unique repo/number match can supply missing fields, never override explicit ones.
  return (!saved.repo || candidate.repo.toLowerCase() === saved.repo.toLowerCase()) &&
    (!saved.number || candidate.number === saved.number) &&
    (!saved.id || candidate.id === saved.id || (saved.fromCache === true && !candidate.id)) &&
    (!saved.owner || candidate.owner?.toLowerCase() === saved.owner.toLowerCase() ||
      (saved.fromCache === true && !candidate.owner))
}

// Bound the search to direct children of common checkout locations. Never descend into projects.
export async function* recoveryDirectories(
  known: string[], home = homedir(), missing?: Omit<PathRecovery, 'candidates'>
) {
  const paths = new Set(missing?.repo ? [missing.path, ...known] : known)
  const parents = new Set([...(missing ? [dirname(missing.path)] : []),
    ...['dev', 'Projects', 'workspace', 'code', 'github', 'Documents'].map(name => join(home, name))])
  for (const parent of parents) {
    try {
      if (isDisallowedWorkspaceRoot(parent) || !lstatSync(parent).isDirectory()) continue
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) paths.add(join(parent, entry.name))
      }
    } catch { /* disconnected volume or inaccessible directory */ }
  }
  const markers = !missing || missing.repo ? ['.git', DATA_DIR] : [DATA_DIR]
  for (const path of paths) {
    try {
      if (path === missing?.path && !missing.repo) continue
      if (!markers.some(marker => lstatSync(join(path, marker), { throwIfNoEntry: false })?.isDirectory())) continue
      yield await inspectDirectory(path)
    } catch { /* candidate vanished or is not a primary checkout */ }
  }
}

export async function recoveryCandidates(
  missing: Omit<PathRecovery, 'candidates'>, known: string[], home = homedir(),
  saved?: RecoveryBoard, onConflict?: () => void
): Promise<string[]> {
  const registered = new Set<string>()
  for (const path of known) {
    if (!path) continue
    registered.add(path)
    try { registered.add(projectRoot(path)) } catch { /* unavailable roots still reserve their registered path */ }
  }
  const matches = new Set<string>()
  for await (const directory of recoveryDirectories(known, home, missing)) {
    const root = directory.root
    if (root !== missing.path && registered.has(root) &&
        localState(root)?.workspaceRoot !== missing.path) continue
    if (missing.repo) {
      if (root === missing.path && directory.initialized) continue
      if ((directory.binding?.repo.toLowerCase() ?? directory.repo) !== missing.repo.toLowerCase()) continue
    } else {
      const state = localState(root)
      if (!state || (state.workspaceRoot !== missing.path && state.title !== missing.name &&
          basename(root) !== basename(missing.path))) continue
    }
    if (!recoveryBindingMatches(directory, saved)) {
      onConflict?.()
      continue
    }
    matches.add(root)
    if (matches.size >= 5) break
  }
  return [...matches]
}
