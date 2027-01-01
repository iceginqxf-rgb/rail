import { describe, expect, it } from 'vitest'
import {
  GH_WEB_LOGIN_ARGS, buildGhWebLoginCommand, buildGhWebLoginInvocation
} from '../src/main/gh-auth'

describe('GitHub browser login entry', () => {
  it('starts the interactive web login without ever switching the active account', () => {
    expect(GH_WEB_LOGIN_ARGS).toEqual([
      'auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'
    ])
    const invocation = buildGhWebLoginInvocation('/opt/homebrew/bin/gh')
    expect(invocation).toEqual({
      file: '/opt/homebrew/bin/gh',
      args: [...GH_WEB_LOGIN_ARGS],
      command: '/opt/homebrew/bin/gh auth login --web --hostname github.com --git-protocol https'
    })
    expect(invocation.command).not.toMatch(/auth\s+switch/)
  })

  it('quotes executable and document paths safely for terminal launch', () => {
    const spaced = '/Applications/GitHub CLI/gh'
    expect(buildGhWebLoginInvocation(spaced).file).toBe(spaced)
    expect(buildGhWebLoginCommand(spaced))
      .toBe(`'${spaced}' auth login --web --hostname github.com --git-protocol https`)
    const quoted = "/tmp/it's/gh"
    expect(buildGhWebLoginCommand(quoted))
      .toBe(`'/tmp/it'\\''s/gh' auth login --web --hostname github.com --git-protocol https`)
  })

  it.each(['', 'gh\nrm', 'gh\0', null as unknown as string])(
    'rejects an unsafe executable path %j', path => {
      expect(() => buildGhWebLoginInvocation(path)).toThrow('Invalid gh CLI path')
    })
})
