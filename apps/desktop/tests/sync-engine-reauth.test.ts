import { describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ epoch: 1, tokenReads: 0 }))

vi.mock('../src/main/gh-auth', () => ({
  discoverGhAccounts: async () => [{ login: 'fixture', active: true }],
  getGhTokenForUser: async () => {
    auth.tokenReads += 1
    return `fixture${auth.epoch}`
  }
}))

import { RailSyncEngine } from '../src/main/sync-engine'

describe('GitHub reauthorization token cache', () => {
  it('invalidates cached gh tokens when scanning accounts after browser login', async () => {
    const accounts: Array<Record<string, unknown>> = []
    const db = {
      listPausedAccounts: () => [],
      getPatToken: () => null,
      upsertAccount: (account: Record<string, unknown>) => accounts.push(account)
    }
    const engine = new RailSyncEngine(db as never)
    ;(engine as unknown as { emitSnapshot: () => void }).emitSnapshot = () => {}

    let firstToken = ''
    await (engine as unknown as {
      callWithToken: (login: string, fn: (token: string) => Promise<void>) => Promise<void>
    }).callWithToken('fixture', async token => { firstToken = token })
    expect(firstToken).toBe('fixture1')
    expect(auth.tokenReads).toBe(1)

    auth.epoch = 2
    await engine.scanConfiguredAccounts()

    let secondToken = ''
    await (engine as unknown as {
      callWithToken: (login: string, fn: (token: string) => Promise<void>) => Promise<void>
    }).callWithToken('fixture', async token => { secondToken = token })
    expect(secondToken).toBe('fixture2')
    expect(auth.tokenReads).toBe(2)
    expect(accounts).toEqual([{ login: 'fixture', source: 'gh' }])
  })
})
