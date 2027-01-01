import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  GH_WEB_LOGIN_ARGS, buildGhWebLoginCommand, buildGhWebLoginInvocation,
  buildGhWebLoginTerminalCommand, parseGhWebLoginStatus, readGhWebLoginStatus
} from '../src/main/gh-auth'

describe('GitHub browser login entry', () => {
  it('requests repository and project scopes without forcing a Git protocol or switching accounts', () => {
    expect(GH_WEB_LOGIN_ARGS).toEqual([
      'auth', 'login', '--web', '--hostname', 'github.com', '--scopes', 'repo,project'
    ])
    const invocation = buildGhWebLoginInvocation('/opt/homebrew/bin/gh')
    expect(invocation).toEqual({
      file: '/opt/homebrew/bin/gh',
      args: [...GH_WEB_LOGIN_ARGS],
      command: '/opt/homebrew/bin/gh auth login --web --hostname github.com --scopes repo,project'
    })
    expect(invocation.args).toEqual(expect.arrayContaining(['repo,project']))
    expect(invocation.args.join(' ')).not.toContain('git-protocol')
    expect(invocation.command).not.toMatch(/auth\s+switch/)
    expect(invocation.command).not.toContain('https')
  })

  it('quotes executable, document and status paths safely for terminal launch', () => {
    const spaced = '/Applications/GitHub CLI/gh'
    expect(buildGhWebLoginInvocation(spaced).file).toBe(spaced)
    expect(buildGhWebLoginCommand(spaced))
      .toBe(`'${spaced}' auth login --web --hostname github.com --scopes repo,project`)
    const quoted = "/tmp/it's/gh"
    expect(buildGhWebLoginCommand(quoted))
      .toBe(`'/tmp/it'\\''s/gh' auth login --web --hostname github.com --scopes repo,project`)

    const statusFile = "/tmp/rail login/it's-status"
    const terminal = buildGhWebLoginTerminalCommand(quoted, statusFile)
    expect(terminal).toContain(`'/tmp/it'\\''s/gh' auth login --web --hostname github.com --scopes repo,project`)
    expect(terminal).toContain(`__rail_login_status='/tmp/rail login/it'\\''s-status'`)
    expect(terminal).toContain('trap')
    expect(terminal).toContain('cancelled')
    expect(terminal).toContain('failed:%s')
    expect(terminal).not.toMatch(/auth\s+switch/)
    expect(terminal).not.toContain('git-protocol')
  })

  it.each(['', 'gh\nrm', 'gh\0', null as unknown as string])(
    'rejects an unsafe executable path %j', path => {
      expect(() => buildGhWebLoginInvocation(path)).toThrow('Invalid gh CLI path')
    })

  it.each(['', 'status\nrm', 'status\0', null as unknown as string])(
    'rejects an unsafe status path %j', path => {
      expect(() => buildGhWebLoginTerminalCommand('gh', path)).toThrow('Invalid login status path')
    })

  it('keeps the interrupt trap inside a subshell and writes the final status', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-gh-trap-test-'))
    try {
      for (const [exe, expected] of [
        ['/usr/bin/true', { status: 'succeeded' }],
        ['/usr/bin/false', { status: 'failed', exitCode: 1 }]
      ] as const) {
        const statusFile = join(dir, `${expected.status}.txt`)
        const command = buildGhWebLoginTerminalCommand(exe, statusFile)
        expect(command.startsWith('(')).toBe(true)
        expect(command.endsWith(')')).toBe(true)
        const result = spawnSync('/bin/sh', ['-c', `${command}; trap`], { encoding: 'utf8' })
        expect(result.status).toBe(0)
        expect(result.stdout).not.toMatch(/exit 130|cancelled/)
        expect(await readGhWebLoginStatus(statusFile)).toEqual(expected)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GitHub browser login completion signal', () => {
  it('parses completion, failure, cancellation and unknown status files', () => {
    expect(parseGhWebLoginStatus('')).toEqual({ status: 'pending' })
    expect(parseGhWebLoginStatus('  \n')).toEqual({ status: 'pending' })
    expect(parseGhWebLoginStatus('succeeded\n')).toEqual({ status: 'succeeded' })
    expect(parseGhWebLoginStatus('cancelled')).toEqual({ status: 'cancelled' })
    expect(parseGhWebLoginStatus('failed:1')).toEqual({ status: 'failed', exitCode: 1 })
    expect(parseGhWebLoginStatus('failed:130')).toEqual({ status: 'failed', exitCode: 130 })
    expect(parseGhWebLoginStatus('unexpected')).toEqual({ status: 'failed' })
  })

  it('reads a missing status file as pending and the shell result as final', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-gh-login-test-'))
    try {
      const file = join(dir, 'status')
      expect(await readGhWebLoginStatus(file)).toEqual({ status: 'pending' })
      writeFileSync(file, 'succeeded')
      expect(await readGhWebLoginStatus(file)).toEqual({ status: 'succeeded' })
      writeFileSync(file, 'failed:2')
      expect(await readGhWebLoginStatus(file)).toEqual({ status: 'failed', exitCode: 2 })
      writeFileSync(file, 'cancelled')
      expect(await readGhWebLoginStatus(file)).toEqual({ status: 'cancelled' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
