import { AsyncLocalStorage } from 'node:async_hooks'
import type { AccountApiQuota, ApiUsageSource } from '../shared/types'
import { githubRest } from './workflow-sync'

/** What one GraphQL response told us about the account's hourly quota. */
export interface GraphQLUsage {
  operation: string
  /** Points GitHub charged. Writes do not report a cost and are counted at GitHub's minimum of 1. */
  cost: number
  limit: number | null
  remaining: number | null
  /** Epoch milliseconds. */
  resetAt: number | null
}

export interface ApiUsageContext {
  source: ApiUsageSource
  login: string | null
  record: ((login: string, source: ApiUsageSource, usage: GraphQLUsage) => void) | null
}

const storage = new AsyncLocalStorage<ApiUsageContext>()

const DEFAULT_CONTEXT: ApiUsageContext = { source: 'other', login: null, record: null }

/** Attributes every GitHub request made inside `fn`, however deep, to the given trigger or account. */
export function withApiUsage<T>(patch: Partial<ApiUsageContext>, fn: () => T): T {
  return storage.run({ ...(storage.getStore() ?? DEFAULT_CONTEXT), ...patch }, fn)
}

export function currentApiUsageSource(): ApiUsageSource {
  return storage.getStore()?.source ?? DEFAULT_CONTEXT.source
}

export function reportGraphQLUsage(usage: GraphQLUsage): void {
  const ctx = storage.getStore()
  if (ctx?.login && ctx.record) ctx.record(ctx.login, ctx.source, usage)
}

const RATE_LIMIT_SELECTION = 'rateLimit { cost limit remaining resetAt }'

/** Reads ask GitHub for their own cost; the field is a plain object, so it adds no points. */
export function withRateLimitSelection(document: string): string {
  if (/\brateLimit\b/.test(document)) return document
  return document.replace(/\}\s*$/, `  ${RATE_LIMIT_SELECTION}\n}`)
}

export function graphqlOperationName(document: string): string {
  return /^\s*(?:query|mutation)\s+([A-Za-z_]\w*)/.exec(document)?.[1] ?? 'anonymous'
}

function headerNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name)
  if (raw === null || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

export function readGraphQLUsage(
  document: string,
  headers: Headers,
  rateLimit: unknown,
  charged: boolean
): GraphQLUsage {
  const body = (rateLimit ?? {}) as {
    cost?: unknown
    limit?: unknown
    remaining?: unknown
    resetAt?: unknown
  }
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const bodyReset = typeof body.resetAt === 'string' ? Date.parse(body.resetAt) : NaN
  const headerReset = headerNumber(headers, 'x-ratelimit-reset')
  return {
    operation: graphqlOperationName(document),
    cost: num(body.cost) ?? (charged ? 1 : 0),
    limit: num(body.limit) ?? headerNumber(headers, 'x-ratelimit-limit'),
    remaining: num(body.remaining) ?? headerNumber(headers, 'x-ratelimit-remaining'),
    resetAt: Number.isFinite(bodyReset)
      ? bodyReset
      : headerReset !== null
        ? headerReset * 1000
        : null
  }
}

/** The account-wide GraphQL quota. GitHub does not charge for this REST call. */
export async function fetchGraphQLQuota(token: string): Promise<AccountApiQuota | null> {
  const res = await githubRest(token, '/rate_limit', undefined, {
    retryDelaysMs: [],
    timeoutMs: 6_000
  })
  const graphql = (res.json?.resources as { graphql?: Record<string, unknown> } | undefined)?.graphql
  const limit = Number(graphql?.limit)
  const remaining = Number(graphql?.remaining)
  const reset = Number(graphql?.reset)
  if (![limit, remaining, reset].every(Number.isFinite) || limit <= 0) return null
  return { limit, used: Math.max(0, limit - remaining), remaining, resetAt: reset * 1000 }
}
