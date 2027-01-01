import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearLatestCliVersionCache, fetchLatestCliVersion, isCliUpdateAvailable,
  parseCliVersion, resolveWorkerUpdate, type FetchLike
} from '../src/main/worker-updates'

afterEach(() => clearLatestCliVersionCache())

describe('Worker CLI real version comparison', () => {
  it('parses semver tags and compares stable and prerelease releases', () => {
    expect(parseCliVersion('v1.2.3')).toMatchObject({ numeric: [1, 2, 3], prerelease: [] })
    expect(parseCliVersion('codex-cli 0.42.0')).toBeNull()
    expect(parseCliVersion('')).toBeNull()
    expect(isCliUpdateAvailable('1.0.0', '1.0.1')).toBe(true)
    expect(isCliUpdateAvailable('1.0.0', '1.0.0')).toBe(false)
    expect(isCliUpdateAvailable('2.0.0', '1.9.9')).toBe(false)
    expect(isCliUpdateAvailable('1.0.0-beta.1', '1.0.0')).toBe(true)
    expect(isCliUpdateAvailable('1.0.0', '1.0.0-beta.1')).toBe(false)
    expect(isCliUpdateAvailable('1.0.0-beta.1', '1.0.0-beta.2')).toBe(true)
    expect(isCliUpdateAvailable('1.0.0', null)).toBe(false)
    expect(isCliUpdateAvailable('unknown', '2.0.0')).toBe(false)
  })

  it('reads npm and Droid release metadata with a shared cache', async () => {
    const fetchImpl = vi.fn<FetchLike>(async url => ({
      ok: true,
      text: async () => url.includes('registry.npmjs.org')
        ? JSON.stringify({ version: '2.4.0' })
        : '#!/usr/bin/env sh\nVER="1.44.1"\n'
    }))
    expect(await fetchLatestCliVersion('codex', fetchImpl)).toBe('2.4.0')
    expect(await fetchLatestCliVersion('codex', fetchImpl)).toBe('2.4.0')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://registry.npmjs.org/@openai/codex/latest')
    expect(await resolveWorkerUpdate('droid', '1.44.0', fetchImpl)).toBe(true)
    expect(fetchImpl.mock.calls[1][0]).toBe('https://app.factory.ai/cli')
    expect(await resolveWorkerUpdate('droid', '1.44.1', fetchImpl)).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('fails closed without network or with unusable metadata', async () => {
    const offline = vi.fn<FetchLike>(async () => {
      throw new Error('offline')
    })
    expect(await resolveWorkerUpdate('claude', '1.0.0', offline)).toBe(false)
    const invalid = vi.fn<FetchLike>(async () => ({ ok: true, text: async () => '<html>' }))
    clearLatestCliVersionCache()
    expect(await fetchLatestCliVersion('pi', invalid)).toBeNull()
    const failed = vi.fn<FetchLike>(async () => ({ ok: false, text: async () => '' }))
    clearLatestCliVersionCache()
    expect(await fetchLatestCliVersion('pi', failed)).toBeNull()
  })
})
