import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getGhShimStatus,
  installGhShim,
  removeShellRcBlock,
  renderGhShimScript,
  SHIM_MARKER_END,
  SHIM_MARKER_START,
  uninstallGhShim,
  updateInstalledGhShim,
  upsertShellRcBlock
} from '../src/main/gh-shim'
import { consumeLocalCompletionHints, type LocalCompletionHint } from '../src/main/local-completion-hints'

function makeCleanEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string> = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: tmpdir()
  }
  return { ...base, ...overrides }
}

describe('gh-shim shell rc helpers', () => {
  it('inserts, updates idempotently, and cleanly removes shell RC blocks', () => {
    const initial = 'export EDITOR=vim\n'
    const once = upsertShellRcBlock(initial)
    expect(once).toContain('export EDITOR=vim')
    expect(once).toContain(SHIM_MARKER_START)
    expect(once).toContain('export PATH="$HOME/.rail/bin:$PATH"')
    expect(once).toContain(SHIM_MARKER_END)

    const twice = upsertShellRcBlock(once)
    expect(twice).toBe(once)

    const removed = removeShellRcBlock(twice)
    expect(removed).toBe('export EDITOR=vim\n')
  })

  it('installs and uninstalls shim + RC files inside an isolated HOME directory', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'rail-shim-home-'))
    const realBinDir = join(fakeHome, 'real-bin')
    mkdirSync(realBinDir, { recursive: true })
    const realGh = join(realBinDir, 'gh')
    writeFileSync(realGh, '#!/bin/sh\necho ok\n', { mode: 0o755 })
    chmodSync(realGh, 0o755)
    writeFileSync(join(fakeHome, '.zshrc'), 'export FOO=1\n', 'utf8')

    const prevPath = process.env.PATH
    process.env.PATH = `${realBinDir}:${prevPath ?? ''}`
    try {
      const before = getGhShimStatus(fakeHome)
      expect(before.installed).toBe(false)
      expect(before.realGhPath).toBe(realGh)

      const afterInstall = installGhShim(fakeHome)
      expect(afterInstall.installed).toBe(true)
      expect(afterInstall.upToDate).toBe(true)
      expect(afterInstall.shellConfigured).toBe(true)
      expect(existsSync(join(fakeHome, '.rail', 'bin', 'gh'))).toBe(true)
      expect(readFileSync(join(fakeHome, '.zshrc'), 'utf8')).toContain('export FOO=1')
      expect(readFileSync(join(fakeHome, '.zshrc'), 'utf8')).toContain(SHIM_MARKER_START)

      const installedPath = join(fakeHome, '.rail', 'bin', 'gh')
      const rcBeforeUpgrade = readFileSync(join(fakeHome, '.zshrc'), 'utf8')
      writeFileSync(installedPath, '#!/bin/bash\n# rail-gh-shim-version: 1\nexit 0\n')
      updateInstalledGhShim(fakeHome)
      expect(getGhShimStatus(fakeHome).upToDate).toBe(true)
      expect(readFileSync(join(fakeHome, '.zshrc'), 'utf8')).toBe(rcBeforeUpgrade)

      const afterUninstall = uninstallGhShim(fakeHome)
      expect(afterUninstall.installed).toBe(false)
      expect(afterUninstall.shellConfigured).toBe(false)
      expect(existsSync(join(fakeHome, '.rail', 'bin', 'gh'))).toBe(false)
      expect(readFileSync(join(fakeHome, '.zshrc'), 'utf8')).toBe('export FOO=1\n')
    } finally {
      process.env.PATH = prevPath
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })
})

describe('gh-shim runtime execution', () => {
  let dir: string
  let shimPath: string
  let argsOutPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rail-gh-exec-'))
    const realGhPath = join(dir, 'real-gh')
    argsOutPath = join(dir, 'captured-args.json')

    // Mock gh binary writes argv (and any --body-file / -F content) as JSON so tests can inspect exact mutations
    writeFileSync(
      realGhPath,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const files = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if ((a === '--body-file' || a === '-F') && args[i + 1]) {
    files[args[i + 1]] = fs.readFileSync(args[i + 1], 'utf8');
  } else if (a.startsWith('--body-file=') || a.startsWith('-F=')) {
    const p = a.slice(a.indexOf('=') + 1);
    files[p] = fs.readFileSync(p, 'utf8');
  }
}
fs.writeFileSync(${JSON.stringify(argsOutPath)}, JSON.stringify({ args, files }));
process.exit(Number(process.env.TEST_GH_EXIT || 0));
`,
      { mode: 0o755 }
    )
    chmodSync(realGhPath, 0o755)

    shimPath = join(dir, 'gh')
    writeFileSync(shimPath, renderGhShimScript(realGhPath), { mode: 0o755 })
    chmodSync(shimPath, 0o755)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function runShim(
    args: string[],
    envOverrides: Record<string, string> = {},
    stdinText?: string,
    cwd = dir
  ): { args: string[]; files: Record<string, string> } {
    execFileSync(shimPath, args, {
      env: makeCleanEnv({ HOME: dir, ...envOverrides }),
      cwd,
      input: stdinText
    })
    return JSON.parse(readFileSync(argsOutPath, 'utf8')) as {
      args: string[]
      files: Record<string, string>
    }
  }

  it('uses only successful scoped writes to record consumable, content-free hints', () => {
    const directory = join(dir, '.rail', 'refresh-hints')
    runShim(['issue', 'comment', '42', '--repo', 'acme/Rail', '--body', 'private issue text'])
    runShim(['pr', 'merge', 'https://github.com/acme/Other/pull/5', '--squash'])
    runShim(['pr', 'create', '--repo=acme/rail', '--title', 'private title', '--body', 'private PR text'], {
      FACTORY_SESSION_ID: 'local-session'
    })
    expect(() => runShim(['pr', 'merge', '5', '-R', 'acme/unrelated'], { TEST_GH_EXIT: '1' })).toThrow()
    runShim(['pr', 'list', '-R', 'acme/unrelated'])
    runShim(['pr', 'create', '--repo', 'acme/unrelated', '--dry-run'])
    runShim(['issue', 'close', '9', '--repo=acme/unrelated'], { RAIL_GH_SHIM_BYPASS: '1' })
    runShim(['pr', 'merge', 'https://github.com/acme/mismatch/pull/5', '-R', 'acme/unrelated'])
    const files = readdirSync(directory)
    expect(files).toHaveLength(3)
    expect(files.map((file) => readFileSync(join(directory, file), 'utf8')).join('')).not.toMatch(/private|local-session|unrelated/)
    expect(() => consumeLocalCompletionHints(() => { throw new Error('Persistence failed') }, dir)).toThrow('Persistence failed')
    expect(readdirSync(directory)).toHaveLength(3)
    const collected: LocalCompletionHint[] = []
    consumeLocalCompletionHints((hints) => collected.push(...hints), dir)
    expect(collected).toEqual(expect.arrayContaining([
      { kind: 'issue', repo: 'acme/rail', number: 42 },
      { kind: 'pr-merge', repo: 'acme/other', number: 5 },
      { kind: 'pr', repo: 'acme/rail', number: null }
    ]))
    expect(readdirSync(directory)).toEqual([])
  })

  it('infers the only GitHub remote and skips a clone with ambiguous remotes', () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
    git('init')
    git('remote', 'add', 'origin', 'git@github.com:acme/rail.git')
    runShim(['issue', 'close', '42'])
    git('remote', 'add', 'upstream', 'https://github.com/other/upstream.git')
    runShim(['issue', 'close', '71'])
    runShim(['issue', 'close', '9', '-R', 'other/upstream'])
    const collected: LocalCompletionHint[] = []
    consumeLocalCompletionHints((hints) => collected.push(...hints), dir)
    expect(collected).toHaveLength(2)
    expect(collected).toEqual(expect.arrayContaining([
      { kind: 'issue', repo: 'acme/rail', number: 42 },
      { kind: 'issue', repo: 'other/upstream', number: 9 }
    ]))
  })

  it('injects factory attribution with session into gh issue comment', () => {
    const res = runShim(['issue', 'comment', '42', '--body', 'Verification finished'], {
      FACTORY_SESSION_ID: 'sess_123'
    })
    expect(res.args).toEqual([
      'issue',
      'comment',
      '42',
      '--body',
      'Verification finished\n\n<!-- rail:agent {"provider":"factory","status":"running","session":"sess_123"} -->'
    ])
  })

  it('injects hermes review status into gh pr create -b', () => {
    const res = runShim(['pr', 'create', '-t', 'feat: x', '-b', 'Closes #42'], {
      HERMES_PROFILE: 'zen'
    })
    expect(res.args).toEqual([
      'pr',
      'create',
      '-t',
      'feat: x',
      '-b',
      'Closes #42\n\n<!-- rail:agent {"provider":"hermes","status":"review"} -->'
    ])
  })

  it('injects marker into --body-file and -F - (stdin) without modifying caller source file', () => {
    const bodyFile = join(dir, 'body.md')
    writeFileSync(bodyFile, 'PR summary line', 'utf8')

    const resFile = runShim(['pr', 'create', '--body-file', bodyFile], {
      CLAUDECODE: '1'
    })
    expect(resFile.args[2]).toBe('--body-file')
    const rewrittenPath = resFile.args[3]
    expect(rewrittenPath).not.toBe(bodyFile)
    expect(resFile.files[rewrittenPath]).toContain('PR summary line')
    expect(resFile.files[rewrittenPath]).toContain(
      '<!-- rail:agent {"provider":"claude","status":"review"} -->'
    )
    expect(readFileSync(bodyFile, 'utf8')).toBe('PR summary line')
    expect(existsSync(rewrittenPath)).toBe(false)

    const resStdin = runShim(['issue', 'create', '-F', '-'], { CODEX_SANDBOX: 'seatbelt' }, 'From stdin')
    const stdinTmpPath = resStdin.args[3]
    expect(resStdin.files[stdinTmpPath]).toContain('From stdin')
    expect(resStdin.files[stdinTmpPath]).toContain(
      '<!-- rail:agent {"provider":"codex","status":"running"} -->'
    )
    expect(existsSync(stdinTmpPath)).toBe(false)
  })

  it('is idempotent when rail:agent comment already exists', () => {
    const existing = 'Done\n<!-- rail:agent {"provider":"factory","status":"review"} -->'
    const res = runShim(['issue', 'comment', '10', '--body', existing], {
      FACTORY_SESSION_ID: 'sess_123'
    })
    expect(res.args).toEqual(['issue', 'comment', '10', '--body', existing])
  })

  it('handles issue close --comment and leaves close without comment untouched', () => {
    const withComment = runShim(['issue', 'close', '7', '--comment', 'Merged!'], {
      HERMES_AGENT: '1'
    })
    expect(withComment.args[4]).toBe(
      'Merged!\n\n<!-- rail:agent {"provider":"hermes","status":"done"} -->'
    )

    const withoutComment = runShim(['issue', 'close', '7', '--reason', 'completed'], {
      HERMES_AGENT: '1'
    })
    expect(withoutComment.args).toEqual(['issue', 'close', '7', '--reason', 'completed'])
  })

  it('passes through non-issue/PR commands and bypass flag untouched', () => {
    const apiCall = runShim(['api', 'graphql', '-f', 'query=...'], {
      FACTORY_SESSION_ID: 'sess_123'
    })
    expect(apiCall.args).toEqual(['api', 'graphql', '-f', 'query=...'])

    const bypassed = runShim(['issue', 'comment', '9', '--body', 'raw'], {
      FACTORY_SESSION_ID: 'sess_123',
      RAIL_GH_SHIM_BYPASS: '1'
    })
    expect(bypassed.args).toEqual(['issue', 'comment', '9', '--body', 'raw'])
  })

  it('never false-matches human shells or macOS system daemons (AMPDeviceDiscoveryAgent / CursorUIViewService)', () => {
    const human = runShim(['issue', 'create', '--body', 'Human issue'], {
      RAIL_GH_SHIM_TEST_ANCESTORS: [
        '/bin/zsh',
        '/usr/bin/login',
        '/Applications/Ghostty.app/Contents/MacOS/ghostty',
        '/System/Library/PrivateFrameworks/MobileDevice.framework/Versions/A/Resources/AMPDeviceDiscoveryAgent',
        '/System/Library/Frameworks/AppKit.framework/Versions/C/XPCServices/CursorUIViewService.xpc/Contents/MacOS/CursorUIViewService'
      ].join('\n')
    })
    expect(human.args).toEqual(['issue', 'create', '--body', 'Human issue'])
  })

  it('detects agents cleanly from desktop app bundle ancestor chain', () => {
    const fromFactoryApp = runShim(['issue', 'comment', '8', '--body', 'From GUI app'], {
      RAIL_GH_SHIM_TEST_ANCESTORS: '/bin/zsh\n/Applications/Factory.app/Contents/MacOS/Factory'
    })
    expect(fromFactoryApp.args[4]).toContain(
      '<!-- rail:agent {"provider":"factory","status":"running"} -->'
    )

    const fromAgyApp = runShim(['-R', 'owner/repo', 'pr', 'create', '--body', 'Ready'], {
      RAIL_GH_SHIM_TEST_ANCESTORS: '/bin/zsh\n/Applications/Antigravity.app/Contents/MacOS/Antigravity'
    })
    expect(fromAgyApp.args[5]).toContain(
      '<!-- rail:agent {"provider":"antigravity","status":"review"} -->'
    )
  })
})
