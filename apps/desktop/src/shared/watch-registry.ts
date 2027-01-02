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

interface WatchRegistry {
  entries: Map<string, WatchEntry>
  activeCount: number
  version: number
}

const registries = new WeakMap<WatchProjectApi, WatchRegistry>()

function keyFor(root: string, workstreamId?: string): string {
  return `${root}\u0000${workstreamId ?? ''}`
}

function registryFor(api: WatchProjectApi): WatchRegistry {
  let registry = registries.get(api)
  if (!registry) {
    registry = { entries: new Map(), activeCount: 0, version: 0 }
    registries.set(api, registry)
  }
  return registry
}

export function acquireSharedWatch(
  api: WatchProjectApi,
  root: string,
  workstreamId?: string
): Promise<void> {
  const registry = registryFor(api)
  const key = keyFor(root, workstreamId)
  let entry = registry.entries.get(key)
  if (!entry) {
    entry = { count: 0, promise: null }
    registry.entries.set(key, entry)
  }
  entry.count += 1
  registry.activeCount += 1
  registry.version += 1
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
      if (registry.entries.get(key) === entry) entry!.promise = null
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
  const registry = registryFor(api)
  const key = keyFor(root, workstreamId)
  const entry = registry.entries.get(key)
  if (!entry) return
  entry.count -= 1
  registry.activeCount = Math.max(0, registry.activeCount - 1)
  registry.version += 1
  if (entry.count > 0) return
  registry.entries.delete(key)
  const releasedVersion = registry.version
  const stop = (): void => {
    // Never stop a newer watcher: either another subscription is active or
    // the registry changed after this release was scheduled.
    if (registry.entries.has(key)) return
    if (registry.activeCount > 0) return
    if (registry.version !== releasedVersion) return
    try {
      void Promise.resolve(api.watchProject(null)).catch(() => {})
    } catch {
      // Watcher shutdown must never throw through UI cleanup.
    }
  }
  if (options.deferred) void Promise.resolve().then(stop)
  else stop()
}
