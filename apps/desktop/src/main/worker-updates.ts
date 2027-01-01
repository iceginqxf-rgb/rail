import type { WorkerCliId } from '../shared/settings-api'

export type FetchResponseLike = {
  ok: boolean
  text(): Promise<string>
}

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<FetchResponseLike>

interface VersionSource {
  url: string
  parse: (body: string) => string | null
}

function npmLatest(pkg: string): VersionSource {
  return {
    url: `https://registry.npmjs.org/${pkg}/latest`,
    parse: body => {
      try {
        const data = JSON.parse(body) as { version?: unknown }
        return typeof data?.version === 'string' ? data.version : null
      } catch {
        return null
      }
    }
  }
}

export const WORKER_CLI_VERSION_SOURCES: Record<WorkerCliId, VersionSource> = {
  codex: npmLatest('@openai/codex'),
  pi: npmLatest('@mariozechner/pi-coding-agent'),
  claude: npmLatest('@anthropic-ai/claude-code'),
  droid: {
    url: 'https://app.factory.ai/cli',
    parse: body => body.match(/^\s*VER="([^"]+)"/m)?.[1]?.trim() || null
  }
}

interface ParsedVersion {
  numeric: [number, number, number]
  prerelease: string[]
}

export function parseCliVersion(value: string | null | undefined): ParsedVersion | null {
  if (typeof value !== 'string') return null
  const match = value
    .trim()
    .match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    numeric: [Number(match[1]), Number(match[2]), Number(match[3] ?? '0')],
    prerelease: match[4] ? match[4].split('.') : []
  }
}

function compareParsedVersion(left: ParsedVersion, right: ParsedVersion): number {
  for (let i = 0; i < 3; i++) {
    if (left.numeric[i] !== right.numeric[i]) {
      return left.numeric[i] > right.numeric[i] ? 1 : -1
    }
  }
  if (!left.prerelease.length || !right.prerelease.length) {
    if (left.prerelease.length === right.prerelease.length) return 0
    return left.prerelease.length ? -1 : 1
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < length; i++) {
    const a = left.prerelease[i]
    const b = right.prerelease[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) return Number(a) > Number(b) ? 1 : -1
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return a > b ? 1 : -1
  }
  return 0
}

export function isCliUpdateAvailable(
  installed: string | null | undefined,
  latest: string | null | undefined
): boolean {
  const current = parseCliVersion(installed)
  const target = parseCliVersion(latest)
  if (!current || !target) return false
  return compareParsedVersion(target, current) > 0
}

const LATEST_VERSION_CACHE_TTL_MS = 6 * 60 * 60_000
const LATEST_VERSION_FAILURE_TTL_MS = 10 * 60_000

interface CachedLatestVersion {
  version: string | null
  expiresAt: number
}

const latestVersionCache = new Map<WorkerCliId, CachedLatestVersion>()

export function clearLatestCliVersionCache(): void {
  latestVersionCache.clear()
}

function defaultFetch(): FetchLike | undefined {
  const candidate = (globalThis as { fetch?: unknown }).fetch
  return typeof candidate === 'function' ? candidate as FetchLike : undefined
}

export async function fetchLatestCliVersion(
  provider: WorkerCliId,
  fetchImpl: FetchLike | undefined = defaultFetch()
): Promise<string | null> {
  const now = Date.now()
  const cached = latestVersionCache.get(provider)
  if (cached && cached.expiresAt > now) return cached.version
  const source = WORKER_CLI_VERSION_SOURCES[provider]
  let version: string | null = null
  if (fetchImpl) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    timer.unref?.()
    try {
      const response = await fetchImpl(source.url, {
        headers: { Accept: 'application/json, text/plain;q=0.9', 'User-Agent': 'Rail' },
        signal: controller.signal
      })
      if (response.ok) version = source.parse(await response.text())
    } catch {
      // Offline, blocked or malformed responses leave the installed CLI in its current state.
    } finally {
      clearTimeout(timer)
    }
  }
  latestVersionCache.set(provider, {
    version,
    expiresAt: now + (version ? LATEST_VERSION_CACHE_TTL_MS : LATEST_VERSION_FAILURE_TTL_MS)
  })
  return version
}

export type WorkerUpdateLookup = (
  provider: WorkerCliId,
  version: string | null | undefined
) => Promise<boolean>

export async function resolveWorkerUpdate(
  provider: WorkerCliId,
  version: string | null | undefined,
  fetchImpl?: FetchLike
): Promise<boolean> {
  if (!version) return false
  const latest = await fetchLatestCliVersion(provider, fetchImpl)
  return isCliUpdateAvailable(version, latest)
}

// Only the packaged desktop app talks to public release metadata. Node tests and
// headless tooling never issue implicit network requests while reading settings.
export const lookupWorkerUpdate: WorkerUpdateLookup = async (provider, version) => {
  if (!process.versions.electron) return false
  return await resolveWorkerUpdate(provider, version)
}
