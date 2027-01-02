// Shared reference-counted project watcher acquisition. The desktop main
// process exposes one active project watcher, so multiple panels watching the
// same workspace/workstream must share it and only release on the last
// subscriber.

export interface WatchProjectApi {
  watchProject(root: string | null, workstreamId?: string): Promise<void> | void
}

interface WatchEntry {
  count: number
  promise: Promise<void> | null
}

const registries = new WeakMap<WatchProjectApi, Map<string, WatchEntry>>()

function keyFor(root: string, workstreamId?: string): string {
  return `${root}\u0000${workstreamId ?? ''}`
}

function mapFor(api: WatchProjectApi): Map<string, WatchEntry> {
  let map = registries.get(api)
  if (!map) {
    map = new Map()
    registries.set(api, map)
  }
  return map
}

export function acquireSharedWatch(
  api: WatchProjectApi,
  root: string,
  workstreamId?: string
): Promise<void> {
  const map = mapFor(api)
  const key = keyFor(root, workstreamId)
  let entry = map.get(key)
  if (!entry) {
    entry = { count: 0, promise: null }
    map.set(key, entry)
  }
  entry.count += 1
  if (!entry.promise) {
    let started: Promise<void>
    try {
      started = Promise.resolve(
        workstreamId === undefined ? api.watchProject(root) : api.watchProject(root, workstreamId)
      )
    } catch (error) {
      started = Promise.reject(error)
    }
    entry.promise = started.catch((error) => {
      if (map.get(key) === entry) entry!.promise = null
      throw error
    })
  }
  return entry.promise
}

export function releaseSharedWatch(
  api: WatchProjectApi,
  root: string,
  workstreamId?: string,
  options: { deferred?: boolean } = {}
): void {
  const map = mapFor(api)
  const key = keyFor(root, workstreamId)
  const entry = map.get(key)
  if (!entry) return
  entry.count -= 1
  if (entry.count > 0) return
  map.delete(key)
  const stop = (): void => {
    // A new subscriber may have arrived before a deferred release ran.
    if (map.has(key)) return
    try {
      void Promise.resolve(api.watchProject(null)).catch(() => {})
    } catch {
      // Watcher shutdown must never throw through UI cleanup.
    }
  }
  if (options.deferred) void Promise.resolve().then(stop)
  else stop()
}
