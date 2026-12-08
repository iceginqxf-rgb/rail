import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getCanonicalSkillDir,
  getRailSkillStatus,
  syncRailSkill,
  uninstallRailSkill
} from '../src/main/rail-skill'
import { installAgentCli } from '../src/main/worktree-dispatch'

const REPO_SKILL_DIR = resolve(__dirname, '..', 'skills', 'rail-kanban')

describe('rail-kanban bundled skill sync', () => {
  let tmpRoot: string
  let homeDir: string
  let sourceDir: string

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'rail-skill-test-'))
    homeDir = join(tmpRoot, 'home')
    sourceDir = join(tmpRoot, 'bundled-skill')
    mkdirSync(homeDir, { recursive: true })
    cpSync(REPO_SKILL_DIR, sourceDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('syncs canonical skill copy and symlinks ~/.agents plus target CLI directory', () => {
    const status = syncRailSkill({
      homeDir,
      sourceDir,
      targetAgentCli: 'droid'
    })

    const canonical = getCanonicalSkillDir(homeDir)
    expect(status.supported).toBe(true)
    expect(status.bundledAvailable).toBe(true)
    expect(status.installed).toBe(true)
    expect(status.upToDate).toBe(true)
    expect(existsSync(join(canonical, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(canonical, 'references', 'rail-project-sync.yml'))).toBe(true)
    expect(statSync(join(canonical, 'scripts', 'bootstrap-project.sh')).mode & 0o111).toBeGreaterThan(0)

    const agentsLink = join(homeDir, '.agents', 'skills', 'rail-kanban')
    const factoryLink = join(homeDir, '.factory', 'skills', 'rail-kanban')
    expect(lstatSync(agentsLink).isSymbolicLink()).toBe(true)
    expect(lstatSync(factoryLink).isSymbolicLink()).toBe(true)
    expect(existsSync(join(factoryLink, 'SKILL.md'))).toBe(true)

    // Unrelated CLI directories are not created when absent/uninstalled
    expect(existsSync(join(homeDir, '.devin'))).toBe(false)
    expect(existsSync(join(homeDir, '.claude'))).toBe(false)
  })

  it('auto-links pre-existing CLI config directories and respects installedClis', () => {
    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    mkdirSync(join(homeDir, '.hermes'), { recursive: true })

    const status = syncRailSkill({
      homeDir,
      sourceDir,
      installedClis: ['codex']
    })

    expect(status.targets.map((t) => t.id)).toEqual(
      expect.arrayContaining(['agents', 'claude', 'codex', 'hermes'])
    )
    expect(status.targets.every((t) => t.linked && t.managed)).toBe(true)
    expect(existsSync(join(homeDir, '.claude', 'skills', 'rail-kanban', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(homeDir, '.hermes', 'skills', 'rail-kanban', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(homeDir, '.codex', 'skills', 'rail-kanban', 'SKILL.md'))).toBe(true)
  })

  it('preserves existing custom user symlinks on sync and uninstall', () => {
    const customSkillDir = join(tmpRoot, 'custom-dev-skill')
    cpSync(REPO_SKILL_DIR, customSkillDir, { recursive: true })
    mkdirSync(join(homeDir, '.claude', 'skills'), { recursive: true })
    const customLink = join(homeDir, '.claude', 'skills', 'rail-kanban')
    symlinkSync(customSkillDir, customLink, 'dir')

    const synced = syncRailSkill({
      homeDir,
      sourceDir,
      installedClis: ['claude']
    })

    const claudeTarget = synced.targets.find((t) => t.id === 'claude')
    const agentsTarget = synced.targets.find((t) => t.id === 'agents')
    expect(claudeTarget?.linked).toBe(true)
    expect(claudeTarget?.managed).toBe(false)
    expect(readlinkSync(customLink)).toBe(customSkillDir)
    expect(agentsTarget?.managed).toBe(true)

    const afterUninstall = uninstallRailSkill({
      homeDir,
      sourceDir,
      installedClis: ['claude']
    })

    // Rail-managed canonical dir and ~/.agents symlink are removed, custom link stays intact
    expect(existsSync(getCanonicalSkillDir(homeDir))).toBe(false)
    expect(existsSync(join(homeDir, '.agents', 'skills', 'rail-kanban'))).toBe(false)
    expect(lstatSync(customLink).isSymbolicLink()).toBe(true)
    expect(readlinkSync(customLink)).toBe(customSkillDir)
    expect(afterUninstall.installed).toBe(false)
  })

  it('detects outdated canonical copy and updates cleanly on re-sync', () => {
    syncRailSkill({ homeDir, sourceDir })
    writeFileSync(join(sourceDir, 'SKILL.md'), '# Updated skill\n', 'utf8')

    const outdated = getRailSkillStatus({ homeDir, sourceDir })
    expect(outdated.installed).toBe(true)
    expect(outdated.upToDate).toBe(false)

    const updated = syncRailSkill({ homeDir, sourceDir })
    expect(updated.upToDate).toBe(true)
  })

  it('automatically syncs rail-kanban skill when installAgentCli runs', () => {
    const res = installAgentCli(
      { agentCli: 'devin', terminalApp: 'terminal' },
      { homeDir, skipLaunch: true }
    )
    expect(res.ok).toBe(true)
    expect(existsSync(join(homeDir, '.agents', 'skills', 'rail-kanban', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(homeDir, '.devin', 'skills', 'rail-kanban', 'SKILL.md'))).toBe(true)
  })
})
