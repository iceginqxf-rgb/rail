interface Entry<T> {
  running: Promise<T> | null
  value: T | undefined
  /** When the last successful read began; 0 when there is none, or when something changed since. */
  readAt: number
  failedAt: number
  changedMeanwhile: boolean
}

/**
 * One gate per kind of data, shared by everything that reads it. A key is never read twice at the
 * same time, and every caller sees how old the last answer is, whoever asked for it.
 */
export class ReadGate<T> {
  private entries = new Map<string, Entry<T>>()

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { running: null, value: undefined, readAt: 0, failedAt: 0, changedMeanwhile: false }
      this.entries.set(key, entry)
    }
    return entry
  }

  /**
   * Joins the read under way or starts one. `fresh` is for data that has just been changed: the
   * read under way may predate the change, so one more follows it.
   */
  async read(key: string, load: () => Promise<T>, opts?: { fresh?: boolean }): Promise<T> {
    const entry = this.entry(key)
    if (opts?.fresh) {
      this.forget(key)
      await entry.running?.catch(() => {})
    }
    // Of several callers that waited, the first starts the read and the others join it.
    if (entry.running) return await entry.running

    const startedAt = Date.now()
    entry.changedMeanwhile = false
    entry.running = Promise.resolve()
      .then(load)
      .then(
        (value) => {
          entry.running = null
          entry.value = value
          entry.failedAt = 0
          entry.readAt = entry.changedMeanwhile ? 0 : startedAt
          return value
        },
        (err) => {
          entry.running = null
          entry.failedAt = Date.now()
          throw err
        }
      )
    return await entry.running
  }

  /** The last answer, also when it is outdated. */
  last(key: string): T | undefined {
    return this.entries.get(key)?.value
  }

  isFresh(key: string, maxAgeMs: number): boolean {
    const readAt = this.readAt(key)
    return readAt > 0 && Date.now() - readAt < maxAgeMs
  }

  failedWithin(key: string, ms: number): boolean {
    const failedAt = this.entries.get(key)?.failedAt ?? 0
    return failedAt > 0 && Date.now() - failedAt < ms
  }

  readAt(key: string): number {
    return this.entries.get(key)?.readAt ?? 0
  }

  /** Marks the answer as outdated, including one that is still on its way. */
  forget(key: string): void {
    const entry = this.entry(key)
    entry.readAt = 0
    entry.changedMeanwhile = true
  }

  keysRead(): string[] {
    return [...this.entries].filter(([, entry]) => entry.readAt > 0).map(([key]) => key)
  }
}
