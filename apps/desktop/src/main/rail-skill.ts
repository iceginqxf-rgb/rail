import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type {
  DispatchAgentCliId,
  RailSkillStatus,
  RailSkillTargetStatus
} from '../shared/types'

export const SKILL_NAME = 'rail-kanban'

interface SkillTargetDef {
  id: string
  label: string
  rootDir: string
  skillsSubdir: string
  alwaysSync?: boolean
  cliId?: DispatchAgentCliId
}

const SKILL_TARGETS: readonly SkillTargetDef[] = [
  {
    id: 'agents',
    label: 'Shared (~/.agents)',
    rootDir: '.agents',
    skillsSubdir: 'skills',
    alwaysSync: true
  },
  { id: 'claude', label: 'Claude Code', rootDir: '.claude', skillsSubdir: 'skills', cliId: 'claude' },
  { id: 'codex', label: 'Codex', rootDir: '.codex', skillsSubdir: 'skills', cliId: 'codex' },
  {
    id: 'droid',
    label: 'Factory Droid',
    rootDir: '.factory',
    skillsSubdir: 'skills',
    cliId: 'droid'
  },
  { id: 'hermes', label: 'Hermes', rootDir: '.hermes', skillsSubdir: 'skills', cliId: 'hermes' },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    rootDir: '.gemini',
    skillsSubdir: 'skills',
    cliId: 'gemini'
  },
  { id: 'amp', label: 'Amp', rootDir: '.config/amp', skillsSubdir: 'skills', cliId: 'amp' },
  {
    id: 'opencode',
    label: 'OpenCode',
    rootDir: '.config/opencode',
    skillsSubdir: 'skills',
    cliId: 'opencode'
  },
  { id: 'devin', label: 'Devin CLI', rootDir: '.devin', skillsSubdir: 'skills', cliId: 'devin' }
] as const

export function getCanonicalSkillDir(homeDir = homedir()): string {
  return join(homeDir, '.rail', 'skills', SKILL_NAME)
}

export function resolveBundledSkillDir(explicitSourceDir?: string): string | null {
  const candidates = [
    explicitSourceDir ?? '',
    process.resourcesPath
      ? join(process.resourcesPath, 'app', 'resources', 'skills', SKILL_NAME)
      : '',
    join(__dirname, '../../resources/skills', SKILL_NAME),
    join(__dirname, '../../skills', SKILL_NAME),
    join(process.cwd(), 'skills', SKILL_NAME)
  ].filter(Boolean)

  for (const dir of candidates) {
    if (existsSync(join(dir, 'SKILL.md'))) {
      return dir
    }
  }
  return null
}

function collectFilesSorted(rootDir: string, relBase = ''): string[] {
  const entries = readdirSync(join(rootDir, relBase), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  )
  const files: string[] = []
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name === '.rail-skill-digest') continue
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...collectFilesSorted(rootDir, rel))
    } else if (entry.isFile()) {
      files.push(rel)
    }
  }
  return files
}

export function computeSkillDigest(dir: string): string {
  const hash = createHash('sha256')
  const files = collectFilesSorted(dir)
  for (const rel of files) {
    hash.update(rel)
    hash.update('\0')
    hash.update(readFileSync(join(dir, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function safeRealpath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

function pointsToCanonicalDir(linkPath: string, canonicalDir: string): boolean {
  try {
    const rawTarget = readlinkSync(linkPath)
    const resolvedTarget = resolve(dirname(linkPath), rawTarget)
    const resolvedCanonical = resolve(canonicalDir)
    if (resolvedTarget === resolvedCanonical) return true
    if (existsSync(canonicalDir) && safeRealpath(resolvedTarget) === safeRealpath(canonicalDir)) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function inspectTarget(
  targetPath: string,
  canonicalDir: string
): { linked: boolean; managed: boolean } {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(targetPath)
  } catch {
    return { linked: false, managed: false }
  }

  if (stat.isSymbolicLink()) {
    const hasSkill = existsSync(join(targetPath, 'SKILL.md'))
    if (pointsToCanonicalDir(targetPath, canonicalDir)) {
      return { linked: hasSkill, managed: true }
    }
    if (hasSkill) {
      return { linked: true, managed: false }
    }
    return { linked: false, managed: false }
  }

  if (stat.isDirectory() && existsSync(join(targetPath, 'SKILL.md'))) {
    return { linked: true, managed: false }
  }

  return { linked: false, managed: false }
}

function buildTargetPath(homeDir: string, target: SkillTargetDef): string {
  return join(homeDir, target.rootDir, target.skillsSubdir, SKILL_NAME)
}

export function getRailSkillStatus(opts?: {
  homeDir?: string
  sourceDir?: string
  installedClis?: DispatchAgentCliId[]
  error?: string
}): RailSkillStatus {
  const homeDir = opts?.homeDir ?? homedir()
  const canonicalPath = getCanonicalSkillDir(homeDir)
  const bundledDir = resolveBundledSkillDir(opts?.sourceDir)
  const bundledAvailable = Boolean(bundledDir)
  const supported = process.platform !== 'win32'
  const installedCliSet = new Set<DispatchAgentCliId>(opts?.installedClis ?? [])

  const targets: RailSkillTargetStatus[] = []
  for (const def of SKILL_TARGETS) {
    const targetPath = buildTargetPath(homeDir, def)
    const state = inspectTarget(targetPath, canonicalPath)
    const rootExists = existsSync(join(homeDir, def.rootDir))
    const cliInstalled = def.cliId ? installedCliSet.has(def.cliId) : false

    if (def.alwaysSync || rootExists || cliInstalled || state.linked) {
      targets.push({
        id: def.id,
        label: def.label,
        path: targetPath,
        linked: state.linked,
        managed: state.managed
      })
    }
  }

  const agentsTarget = targets.find((t) => t.id === 'agents')
  const canonicalHasSkill = existsSync(join(canonicalPath, 'SKILL.md'))
  const installed = Boolean((canonicalHasSkill && agentsTarget?.linked) || agentsTarget?.linked)

  let upToDate = false
  if (installed) {
    if (!bundledDir) {
      upToDate = true
    } else if (!canonicalHasSkill) {
      upToDate = targets.every((t) => t.linked)
    } else {
      try {
        const bundledDigest = computeSkillDigest(bundledDir)
        const canonicalDigest = computeSkillDigest(canonicalPath)
        upToDate = bundledDigest === canonicalDigest && targets.every((t) => t.linked)
      } catch {
        upToDate = false
      }
    }
  }

  return {
    supported,
    bundledAvailable,
    installed,
    upToDate,
    canonicalPath,
    targets,
    ...(opts?.error ? { error: opts.error } : {})
  }
}

export function syncRailSkill(opts?: {
  homeDir?: string
  sourceDir?: string
  targetAgentCli?: DispatchAgentCliId
  installedClis?: DispatchAgentCliId[]
}): RailSkillStatus {
  const homeDir = opts?.homeDir ?? homedir()
  if (process.platform === 'win32') {
    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: opts?.installedClis,
      error: 'Automatic skill symlink sync is currently supported on macOS and Linux only'
    })
  }

  const bundledDir = resolveBundledSkillDir(opts?.sourceDir)
  if (!bundledDir) {
    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: opts?.installedClis,
      error: 'Bundled rail-kanban skill not found'
    })
  }

  const canonicalDir = getCanonicalSkillDir(homeDir)
  try {
    const bundledDigest = computeSkillDigest(bundledDir)
    const needsCopy =
      !existsSync(join(canonicalDir, 'SKILL.md')) ||
      computeSkillDigest(canonicalDir) !== bundledDigest

    if (needsCopy) {
      mkdirSync(dirname(canonicalDir), { recursive: true })
      rmSync(canonicalDir, { recursive: true, force: true })
      cpSync(bundledDir, canonicalDir, { recursive: true })
      const scriptsDir = join(canonicalDir, 'scripts')
      for (const name of existsSync(scriptsDir) ? readdirSync(scriptsDir) : []) {
        if (name.endsWith('.sh')) chmodSync(join(scriptsDir, name), 0o755)
      }
    }

    const installedCliSet = new Set<DispatchAgentCliId>(opts?.installedClis ?? [])
    for (const def of SKILL_TARGETS) {
      const rootExists = existsSync(join(homeDir, def.rootDir))
      const isTargeted = Boolean(opts?.targetAgentCli && def.cliId === opts.targetAgentCli)
      const isInstalled = Boolean(def.cliId && installedCliSet.has(def.cliId))

      if (!def.alwaysSync && !rootExists && !isTargeted && !isInstalled) {
        continue
      }

      const targetPath = buildTargetPath(homeDir, def)
      const state = inspectTarget(targetPath, canonicalDir)
      if (state.linked) {
        continue
      }

      mkdirSync(dirname(targetPath), { recursive: true })
      try {
        const existingStat = lstatSync(targetPath)
        if (existingStat.isSymbolicLink() && !existsSync(join(targetPath, 'SKILL.md'))) {
          unlinkSync(targetPath)
        }
      } catch {
        // nothing to unlink
      }

      if (!existsSync(targetPath)) {
        symlinkSync(canonicalDir, targetPath, 'dir')
      }
    }

    const mergedInstalled = Array.from(
      new Set<DispatchAgentCliId>([
        ...(opts?.installedClis ?? []),
        ...(opts?.targetAgentCli ? [opts.targetAgentCli] : [])
      ])
    )
    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: mergedInstalled
    })
  } catch (err) {
    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: opts?.installedClis,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

export function uninstallRailSkill(opts?: {
  homeDir?: string
  sourceDir?: string
  installedClis?: DispatchAgentCliId[]
}): RailSkillStatus {
  const homeDir = opts?.homeDir ?? homedir()
  const canonicalDir = getCanonicalSkillDir(homeDir)

  try {
    for (const def of SKILL_TARGETS) {
      const targetPath = buildTargetPath(homeDir, def)
      try {
        const stat = lstatSync(targetPath)
        if (stat.isSymbolicLink() && pointsToCanonicalDir(targetPath, canonicalDir)) {
          unlinkSync(targetPath)
        }
      } catch {
        // ignore missing targets
      }
    }

    if (existsSync(canonicalDir)) {
      rmSync(canonicalDir, { recursive: true, force: true })
    }

    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: opts?.installedClis
    })
  } catch (err) {
    return getRailSkillStatus({
      homeDir,
      sourceDir: opts?.sourceDir,
      installedClis: opts?.installedClis,
      error: err instanceof Error ? err.message : String(err)
    })
  }
}
