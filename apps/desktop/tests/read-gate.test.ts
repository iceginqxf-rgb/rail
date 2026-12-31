import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReadGate } from '../src/main/read-gate'

describe('ReadGate', () => {
  let nowMs: number
  let gate: ReadGate<string>
  /** A read that ends when told to. */
  function pending() {
    let resolve!: (value: string) => void
    let reject!: (err: Error) => void
    const load = vi.fn(
      () =>
        new Promise<string>((ok, fail) => {
          resolve = ok
          reject = fail
        })
    )
    return { load, resolve: (v: string) => resolve(v), reject: (e: Error) => reject(e) }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  beforeEach(() => {
    nowMs = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    gate = new ReadGate()
  })
  afterEach(() => vi.restoreAllMocks())

  it('reads once for everyone who asks meanwhile, and keys do not wait for each other', async () => {
    const a = pending()
    const other = vi.fn(async () => 'b')
    const reads = [gate.read('a', a.load), gate.read('a', a.load), gate.read('a', a.load)]
    expect(await gate.read('b', other)).toBe('b')
    a.resolve('one')
    expect(await Promise.all(reads)).toEqual(['one', 'one', 'one'])
    expect(a.load).toHaveBeenCalledTimes(1)
  })

  it('tells the age from when the read began, not from when it ended', async () => {
    const a = pending()
    const read = gate.read('a', a.load)
    nowMs += 5_000
    await settle()
    a.resolve('one')
    await read
    expect(gate.readAt('a')).toBe(1_000_000)
    expect(gate.isFresh('a', 5_000)).toBe(false)
    expect(gate.isFresh('a', 5_001)).toBe(true)
  })

  it('reads once more after a change, shared by all who waited for it', async () => {
    const before = pending()
    const old = gate.read('a', before.load)
    await settle()
    const after = vi.fn(async () => 'new')
    const fresh = [gate.read('a', after, { fresh: true }), gate.read('a', after, { fresh: true })]
    before.resolve('old')
    expect(await old).toBe('old')
    expect(await Promise.all(fresh)).toEqual(['new', 'new'])
    expect(after).toHaveBeenCalledTimes(1)
    expect(gate.readAt('a')).toBe(nowMs)
  })

  it('does not call an answer fresh when the change came while it was on its way', async () => {
    const a = pending()
    const read = gate.read('a', a.load)
    await settle()
    gate.forget('a')
    a.resolve('one')
    await read
    expect(gate.last('a')).toBe('one')
    expect(gate.isFresh('a', 60_000)).toBe(false)
  })

  it('keeps the last answer when a read fails, and can be asked again', async () => {
    await gate.read('a', async () => 'one')
    nowMs += 1_000
    const failing = async (): Promise<string> => {
      throw new Error('offline')
    }
    await expect(gate.read('a', failing)).rejects.toThrow('offline')
    expect(gate.last('a')).toBe('one')
    expect(gate.readAt('a')).toBe(1_000_000)
    expect(gate.failedWithin('a', 1_000)).toBe(true)
    expect(await gate.read('a', async () => 'two')).toBe('two')
    expect(gate.failedWithin('a', 1_000)).toBe(false)
  })
})
