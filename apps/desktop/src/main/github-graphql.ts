import {
  correlateCloseEventsWithComments,
  extractAgentSessionsFromSignals,
  extractCommentAgentSessions,
  type CommitAttributionSignal
} from '../shared/agent-sessions'
import { UncertainGitHubWriteError, isUncertainWriteError } from '../shared/error-messages'
import { isRateLimitMessage, isSecondaryRateLimit } from '../shared/sync-policy'
import { readGraphQLUsage, reportGraphQLUsage, withRateLimitSelection } from './api-usage'
import type {
  AgentSession,
  PullRequestClosingIssueRef,
  PullRequestMergeMethod,
  RailComment,
  RailLinkedPR,
  RailPullRequest,
  RailTimelineEvent,
  RepoSummary
} from '../shared/types'

const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql'

export class GitHubGraphQLError extends Error {
  status: number
  isRateLimit: boolean
  rateLimitResetAt: number | null
  retryAfterHeader: string | null
  constructor(
    message: string,
    status = 200,
    opts?: {
      isRateLimit?: boolean
      rateLimitResetAt?: number | null
      retryAfterHeader?: string | null
    }
  ) {
    super(message)
    this.name = 'GitHubGraphQLError'
    this.status = status
    this.isRateLimit = Boolean(opts?.isRateLimit)
    this.rateLimitResetAt = opts?.rateLimitResetAt ?? null
    this.retryAfterHeader = opts?.retryAfterHeader ?? null
  }
}

const GRAPHQL_RETRY_DELAYS_MS = [400, 1000]
const GRAPHQL_TIMEOUT_MS = 20_000

export interface GraphQLRequestDeps {
  fetchImpl?: typeof fetch
  retryDelaysMs?: number[]
  timeoutMs?: number
}

export function isGraphQLMutation(document: string): boolean {
  const withoutComments = document.replace(/#[^\n]*/g, '')
  const trimmed = withoutComments.trim()
  if (!trimmed) return true
  if (/^mutation(?:\s|\(|$)/.test(trimmed)) return true
  if (/^subscription(?:\s|\(|$)/.test(trimmed)) return true
  if (/^query(?:\s|\(|$)|^\{/.test(trimmed)) {
    const withoutStrings = trimmed.replace(/"(?:\\.|[^"\\])*"/g, '""')
    return /(?:^|[\s}])mutation(?:\s|\(|$)/.test(withoutStrings)
  }
  return true
}

export async function graphqlRequest<T>(
  token: string,
  query: string,
  variables: Record<string, unknown> = {},
  maxAttempts = 3,
  deps?: GraphQLRequestDeps
): Promise<T> {
  const fetchImpl = deps?.fetchImpl ?? fetch
  const retryDelays = deps?.retryDelaysMs ?? GRAPHQL_RETRY_DELAYS_MS
  const timeoutMs = deps?.timeoutMs ?? GRAPHQL_TIMEOUT_MS
  const isWrite = isGraphQLMutation(query)
  const effectiveMaxAttempts = isWrite ? 1 : Math.max(1, maxAttempts)
  const document = isWrite ? query : withRateLimitSelection(query)
  let lastError: unknown = null

  for (let attempt = 0; attempt < effectiveMaxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(GITHUB_GRAPHQL_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `bearer ${token}`,
          'Content-Type': 'application/json',
          'GraphQL-Features': 'sub_issues',
          'User-Agent': 'Rail-Desktop/0.1.0'
        },
        body: JSON.stringify({ query: document, variables })
      })

      const resetHeader = res.headers.get('x-ratelimit-reset')
      const parsedReset = resetHeader ? Number(resetHeader) : NaN
      const rateLimitResetAt = Number.isFinite(parsedReset) ? parsedReset : null
      const retryAfterHeader = res.headers.get('retry-after')
      const remainingHeader = res.headers.get('x-ratelimit-remaining')
      const remaining = remainingHeader ? Number(remainingHeader) : null
      const quotaExhausted = remaining === 0
      const resetFor = (message: string): number | null =>
        isSecondaryRateLimit(message, remaining) ? null : rateLimitResetAt

      if (!res.ok) {
        reportGraphQLUsage(readGraphQLUsage(query, res.headers, null, false))
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          const text = await res.text().catch(() => '')
          if (!isWrite && attempt + 1 < effectiveMaxAttempts) {
            await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 600))
            continue
          }
          if (isWrite) {
            throw new UncertainGitHubWriteError(
              'graphql_mutation',
              `GitHub API HTTP ${res.status}: ${text}`
            )
          }
          const isRateLimit =
            quotaExhausted || Boolean(retryAfterHeader) || isRateLimitMessage(text, res.status)
          throw new GitHubGraphQLError(`GitHub API HTTP ${res.status}: ${text}`, res.status, {
            isRateLimit,
            rateLimitResetAt: resetFor(text),
            retryAfterHeader
          })
        }
        const text = await res.text().catch(() => '')
        const isRateLimit =
          quotaExhausted || Boolean(retryAfterHeader) || isRateLimitMessage(text, res.status)
        throw new GitHubGraphQLError(`GitHub API HTTP ${res.status}: ${text}`, res.status, {
          isRateLimit,
          rateLimitResetAt: resetFor(text),
          retryAfterHeader
        })
      }

      const json = (await res.json()) as {
        data?: T
        errors?: Array<{ message: string; type?: string }>
      }
      reportGraphQLUsage(
        readGraphQLUsage(
          query,
          res.headers,
          (json.data as { rateLimit?: unknown } | undefined)?.rateLimit,
          Boolean(json.data)
        )
      )

      if (json.errors && json.errors.length > 0) {
        const msg = json.errors.map((e) => e.message).join('; ')
        const isRateLimit =
          quotaExhausted ||
          Boolean(retryAfterHeader) ||
          json.errors.some((e) => e.type === 'RATE_LIMIT') ||
          isRateLimitMessage(msg, res.status)
        throw new GitHubGraphQLError(msg, res.status, {
          isRateLimit,
          rateLimitResetAt: resetFor(msg),
          retryAfterHeader
        })
      }

      if (!json.data) {
        if (isWrite) {
          throw new UncertainGitHubWriteError(
            'graphql_mutation',
            'GitHub GraphQL returned empty data'
          )
        }
        throw new GitHubGraphQLError('GitHub GraphQL returned empty data', res.status)
      }

      return json.data
    } catch (err) {
      lastError = err
      if (err instanceof UncertainGitHubWriteError || err instanceof GitHubGraphQLError) {
        throw err
      }
      if (isWrite) {
        throw new UncertainGitHubWriteError(
          'graphql_mutation',
          err instanceof Error ? err.message : String(err),
          err
        )
      }
      if (attempt + 1 < effectiveMaxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 600))
        continue
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export async function fetchViewer(
  token: string
): Promise<{ id: string; login: string; avatarUrl: string }> {
  const data = await graphqlRequest<{
    viewer: { id: string; login: string; avatarUrl: string }
  }>(
    token,
    `query RailViewer {
      viewer {
        id
        login
        avatarUrl
      }
    }`
  )
  return data.viewer
}


interface RawTimelineNode {
  __typename?: string
  id?: string
  createdAt?: string
  actor?: { login: string; avatarUrl: string } | null
  label?: { name: string; color: string } | null
  assignee?: { login?: string } | null
  stateReason?: string | null
  source?: {
    __typename?: string
    id?: string
    number?: number
    title?: string
    body?: string | null
    url?: string
    state?: 'OPEN' | 'CLOSED' | 'MERGED'
    isDraft?: boolean
    mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
    mergeStateStatus?: string | null
    headRefName?: string
    headRefOid?: string
    baseRefName?: string
    additions?: number
    deletions?: number
    changedFiles?: number
    reviewDecision?: string | null
    mergedAt?: string | null
    author?: { login: string; avatarUrl?: string } | null
    commits?: {
      nodes: Array<{
        commit?: {
          message?: string | null
          author?: {
            email?: string | null
            name?: string | null
            user?: { login?: string | null } | null
          } | null
          statusCheckRollup?: {
            state?: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null
          } | null
        } | null
      } | null>
    } | null
  } | null
  commit?: {
    oid?: string
    abbreviatedOid?: string
    message?: string | null
    messageHeadline?: string
    commitUrl?: string
    author?: {
      email?: string | null
      name?: string | null
      user?: { login?: string | null } | null
    } | null
  } | null
  previousTitle?: string | null
  currentTitle?: string | null
}

function extractTimelineNodeAgentSessions(node: RawTimelineNode): AgentSession[] {
  const chunks: string[] = []
  const botLogins: Array<string | null | undefined> = [node.actor?.login]
  const commits: CommitAttributionSignal[] = []

  if (node.__typename === 'CrossReferencedEvent') {
    const src = node.source
    if (src?.__typename === 'PullRequest') {
      if (src.body) chunks.push(src.body)
      if (src.author?.login) botLogins.push(src.author.login)
      for (const cmNode of src.commits?.nodes ?? []) {
        const cm = cmNode?.commit
        if (!cm) continue
        commits.push({
          message: cm.message,
          authorEmail: cm.author?.email,
          authorName: cm.author?.name,
          authorLogin: cm.author?.user?.login
        })
      }
    } else if (src?.__typename === 'Issue' && src.author?.login) {
      botLogins.push(src.author.login)
    }
  } else if (node.__typename === 'ReferencedEvent' && node.commit) {
    commits.push({
      message: node.commit.message ?? node.commit.messageHeadline,
      authorEmail: node.commit.author?.email,
      authorName: node.commit.author?.name,
      authorLogin: node.commit.author?.user?.login
    })
  }

  return extractAgentSessionsFromSignals({ chunks, botLogins, commits })
}

function buildTimelineEventBase(node: RawTimelineNode): RailTimelineEvent | null {
  if (!node.__typename || !node.id || !node.createdAt) return null
  const actorLogin = node.actor?.login ?? 'github'
  const actorAvatarUrl = node.actor?.avatarUrl ?? ''

  switch (node.__typename) {
    case 'LabeledEvent':
      return {
        id: node.id,
        kind: 'labeled',
        actorLogin,
        actorAvatarUrl,
        summary: 'added label',
        targetLabel: node.label?.name,
        targetColor: node.label?.color,
        createdAt: node.createdAt
      }
    case 'UnlabeledEvent':
      return {
        id: node.id,
        kind: 'unlabeled',
        actorLogin,
        actorAvatarUrl,
        summary: 'removed label',
        targetLabel: node.label?.name,
        targetColor: node.label?.color,
        createdAt: node.createdAt
      }
    case 'AssignedEvent':
      return {
        id: node.id,
        kind: 'assigned',
        actorLogin,
        actorAvatarUrl,
        summary: node.assignee?.login ? `assigned to ${node.assignee.login}` : 'assigned an owner',
        createdAt: node.createdAt
      }
    case 'UnassignedEvent':
      return {
        id: node.id,
        kind: 'unassigned',
        actorLogin,
        actorAvatarUrl,
        summary: node.assignee?.login
          ? `unassigned ${node.assignee.login}`
          : 'removed assignee',
        createdAt: node.createdAt
      }
    case 'ClosedEvent':
      return {
        id: node.id,
        kind: 'closed',
        actorLogin,
        actorAvatarUrl,
        summary:
          node.stateReason === 'NOT_PLANNED'
            ? 'closed as not planned'
            : 'closed as completed',
        createdAt: node.createdAt
      }
    case 'ReopenedEvent':
      return {
        id: node.id,
        kind: 'reopened',
        actorLogin,
        actorAvatarUrl,
        summary: 'reopened',
        createdAt: node.createdAt
      }
    case 'CrossReferencedEvent': {
      const src = node.source
      const isPr = src?.__typename === 'PullRequest'
      const label = src?.number
        ? `${isPr ? 'PR ' : ''}#${src.number}${src.title ? ` ${src.title}` : ''}`
        : undefined
      return {
        id: node.id,
        kind: 'cross_referenced',
        actorLogin,
        actorAvatarUrl,
        summary: isPr ? 'referenced in PR' : 'added related issue',
        targetLabel: label,
        targetUrl: src?.url,
        targetNumber: !isPr ? src?.number : undefined,
        createdAt: node.createdAt
      }
    }
    case 'ReferencedEvent': {
      const sha = node.commit?.abbreviatedOid || node.commit?.oid?.slice(0, 7)
      const headline = node.commit?.messageHeadline
      return {
        id: node.id,
        kind: 'referenced_commit',
        actorLogin,
        actorAvatarUrl,
        summary: 'referenced commit',
        targetLabel: sha ? `${sha}${headline ? ` ${headline}` : ''}` : headline,
        targetUrl: node.commit?.commitUrl,
        createdAt: node.createdAt
      }
    }
    case 'RenamedTitleEvent':
      return {
        id: node.id,
        kind: 'renamed',
        actorLogin,
        actorAvatarUrl,
        summary: 'renamed the issue',
        targetLabel: node.currentTitle ?? undefined,
        createdAt: node.createdAt
      }
    default:
      return null
  }
}

function mapTimelineNode(node: RawTimelineNode): RailTimelineEvent | null {
  const base = buildTimelineEventBase(node)
  if (!base) return null
  const agentSessions = extractTimelineNodeAgentSessions(node)
  return agentSessions.length > 0 ? { ...base, agentSessions } : base
}

export async function fetchIssueDetails(
  token: string,
  issueId: string
): Promise<{
  body: string
  comments: RailComment[]
  events: RailTimelineEvent[]
  linkedPrs: RailLinkedPR[]
  detectedSessions: AgentSession[]
  commentsTotal: number
}> {
  interface IssueDetailsResponse {
    node: {
      body?: string | null
      createdAt?: string | null
      author?: { login: string; avatarUrl: string } | null
      comments?: {
        totalCount?: number
        nodes: Array<{
          id: string
          body: string
          url: string
          createdAt: string
          updatedAt: string
          author?: { login: string; avatarUrl: string } | null
        } | null>
      }
      timelineItems?: {
        nodes: Array<RawTimelineNode | null>
      }
    } | null
  }

  const buildTimelineQuery = (prSelection: string): string => `query RailIssueActivity($issueId: ID!) {
        node(id: $issueId) {
          ... on Issue {
            body
            createdAt
            author {
              login
              avatarUrl
            }
            comments(last: 60) {
              totalCount
              nodes {
                id
                body
                url
                createdAt
                updatedAt
                author {
                  login
                  avatarUrl
                }
              }
            }
            timelineItems(
              first: 80,
              itemTypes: [
                LABELED_EVENT,
                UNLABELED_EVENT,
                ASSIGNED_EVENT,
                UNASSIGNED_EVENT,
                CLOSED_EVENT,
                REOPENED_EVENT,
                CROSS_REFERENCED_EVENT,
                REFERENCED_EVENT,
                RENAMED_TITLE_EVENT
              ]
            ) {
              nodes {
                __typename
                ... on LabeledEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  label { name color }
                }
                ... on UnlabeledEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  label { name color }
                }
                ... on AssignedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  assignee {
                    ... on User { login }
                    ... on Bot { login }
                    ... on Mannequin { login }
                  }
                }
                ... on UnassignedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  assignee {
                    ... on User { login }
                    ... on Bot { login }
                    ... on Mannequin { login }
                  }
                }
                ... on ClosedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  stateReason
                }
                ... on ReopenedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                }
                ... on CrossReferencedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  source {
                    __typename
                    ... on Issue { number title url author { login } }
                    ... on PullRequest {
                      ${prSelection}
                    }
                  }
                }
                ... on ReferencedEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  commit {
                    oid
                    abbreviatedOid
                    message
                    messageHeadline
                    commitUrl
                    author {
                      email
                      name
                      user { login }
                    }
                  }
                }
                ... on RenamedTitleEvent {
                  id
                  createdAt
                  actor { login avatarUrl }
                  previousTitle
                  currentTitle
                }
              }
            }
          }
        }
      }`

  const fullPrSelection = `id
                      number
                      title
                      body
                      url
                      state
                      isDraft
                      mergeable
                      mergeStateStatus
                      headRefName
                      headRefOid
                      baseRefName
                      additions
                      deletions
                      changedFiles
                      reviewDecision
                      mergedAt
                      author { login avatarUrl }
                      commits(last: 8) {
                        nodes {
                          commit {
                            message
                            author {
                              email
                              name
                              user { login }
                            }
                            statusCheckRollup {
                              state
                            }
                          }
                        }
                      }`

  const simplifiedPrSelection = `id
                      number
                      title
                      body
                      url
                      state
                      isDraft
                      headRefName
                      headRefOid
                      baseRefName
                      additions
                      deletions
                      changedFiles
                      reviewDecision
                      mergedAt
                      author { login avatarUrl }`

  // A smaller query helps when GitHub rejects or chokes on this one, not when it cannot be reached.
  const rethrowUnlessSmallerHelps = (err: unknown): void => {
    if (!(err instanceof GitHubGraphQLError) || err.isRateLimit || err.status === 401) throw err
  }

  let data: IssueDetailsResponse
  try {
    data = await graphqlRequest<IssueDetailsResponse>(token, buildTimelineQuery(fullPrSelection), {
      issueId
    })
  } catch (err) {
    rethrowUnlessSmallerHelps(err)
    try {
      data = await graphqlRequest<IssueDetailsResponse>(
        token,
        buildTimelineQuery(simplifiedPrSelection),
        { issueId },
        1
      )
    } catch (err) {
      rethrowUnlessSmallerHelps(err)
      data = await graphqlRequest<IssueDetailsResponse>(
        token,
        `query RailIssueComments($issueId: ID!) {
          node(id: $issueId) {
            ... on Issue {
              body
              createdAt
              author {
                login
                avatarUrl
              }
              comments(last: 60) {
                totalCount
                nodes {
                  id
                  body
                  url
                  createdAt
                  updatedAt
                  author {
                    login
                    avatarUrl
                  }
                }
              }
            }
          }
        }`,
        { issueId },
        1
      )
    }
  }

  const comments: RailComment[] = (data.node?.comments?.nodes ?? [])
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => {
      const authorLogin = c.author?.login ?? 'unknown'
      const body = c.body ?? ''
      const agentSessions = extractCommentAgentSessions({ body, authorLogin })
      return {
        id: c.id,
        issueId,
        authorLogin,
        authorAvatarUrl: c.author?.avatarUrl ?? '',
        body,
        url: c.url ?? '',
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        ...(agentSessions.length > 0 ? { agentSessions } : {})
      }
    })

  const events: RailTimelineEvent[] = []
  if (data.node?.createdAt) {
    const createdSessions = extractAgentSessionsFromSignals({
      chunks: [data.node.body ?? ''],
      botLogins: [data.node.author?.login]
    })
    events.push({
      id: `${issueId}:created`,
      kind: 'created',
      actorLogin: data.node.author?.login ?? 'github',
      actorAvatarUrl: data.node.author?.avatarUrl ?? '',
      summary: 'created the issue',
      createdAt: data.node.createdAt,
      ...(createdSessions.length > 0 ? { agentSessions: createdSessions } : {})
    })
  }

  const prMap = new Map<string, RailLinkedPR>()
  const extraChunks: string[] = []
  const botLogins: Array<string | null | undefined> = [
    data.node?.author?.login,
    ...comments.map((c) => c.authorLogin)
  ]
  const commitSignals: CommitAttributionSignal[] = []

  for (const rawNode of data.node?.timelineItems?.nodes ?? []) {
    if (!rawNode) continue
    const mapped = mapTimelineNode(rawNode)
    if (mapped) events.push(mapped)

    if (rawNode.__typename === 'CrossReferencedEvent') {
      const src = rawNode.source
      if (src?.__typename === 'PullRequest' && src.id) {
        const prId = src.id
        const commitNodes = src.commits?.nodes ?? []
        const lastCommit = commitNodes[commitNodes.length - 1]?.commit
        const rollupState = lastCommit?.statusCheckRollup?.state ?? null
        if (src.body) extraChunks.push(src.body)
        if (src.author?.login) botLogins.push(src.author.login)
        for (const cmNode of commitNodes) {
          const cm = cmNode?.commit
          if (!cm) continue
          commitSignals.push({
            message: cm.message,
            authorEmail: cm.author?.email,
            authorName: cm.author?.name,
            authorLogin: cm.author?.user?.login
          })
        }
        prMap.set(prId, {
          id: prId,
          number: src.number ?? 0,
          title: src.title ?? '',
          url: src.url ?? '',
          state: src.state ?? 'OPEN',
          isDraft: Boolean(src.isDraft),
          mergeable: src.mergeable ?? 'UNKNOWN',
          mergeStateStatus: src.mergeStateStatus ?? null,
          headRefName: src.headRefName ?? '',
          headRefOid: src.headRefOid ?? null,
          baseRefName: src.baseRefName ?? '',
          additions: src.additions ?? 0,
          deletions: src.deletions ?? 0,
          changedFiles: src.changedFiles ?? 0,
          reviewDecision: src.reviewDecision ?? null,
          checksState: rollupState,
          authorLogin: src.author?.login ?? 'unknown',
          authorAvatarUrl: src.author?.avatarUrl ?? '',
          mergedAt: src.mergedAt ?? null
        })
      }
    } else if (rawNode.__typename === 'ReferencedEvent' && rawNode.commit) {
      commitSignals.push({
        message: rawNode.commit.message ?? rawNode.commit.messageHeadline,
        authorEmail: rawNode.commit.author?.email,
        authorName: rawNode.commit.author?.name,
        authorLogin: rawNode.commit.author?.user?.login
      })
    }
  }

  const detectedSessions = extractAgentSessionsFromSignals({
    chunks: [data.node?.body ?? '', ...comments.map((c) => c.body), ...extraChunks],
    botLogins,
    commits: commitSignals
  })

  const correlatedEvents = correlateCloseEventsWithComments(events, comments)

  const stateRank = (s: RailLinkedPR['state']): number =>
    s === 'OPEN' ? 0 : s === 'MERGED' ? 1 : 2

  const linkedPrs = Array.from(prMap.values()).sort((a, b) => {
    const rDiff = stateRank(a.state) - stateRank(b.state)
    return rDiff !== 0 ? rDiff : b.number - a.number
  })

  return {
    body: data.node?.body ?? '',
    comments,
    events: correlatedEvents,
    linkedPrs,
    detectedSessions,
    commentsTotal: data.node?.comments?.totalCount ?? comments.length
  }
}

const VIEWER_REPO_PAGE_LIMIT = 5
const VIEWER_REPO_PAGE_SIZE = 100

interface ViewerReposConnection {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: Array<{
    id: string
    nameWithOwner: string
    isPrivate: boolean
    updatedAt: string
  } | null>
}

interface ViewerReposResponse {
  viewer: { repositories: ViewerReposConnection }
}

const VIEWER_REPOS_QUERY = `query RailRepos($after: String) {
  viewer {
    repositories(
      first: ${VIEWER_REPO_PAGE_SIZE}
      after: $after
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
      orderBy: { field: UPDATED_AT, direction: DESC }
    ) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        id
        nameWithOwner
        isPrivate
        updatedAt
      }
    }
  }
}`

export async function fetchViewerRepos(
  token: string,
  accountLogin: string
): Promise<RepoSummary[]> {
  const out: RepoSummary[] = []
  const seen = new Set<string>()
  let after: string | null = null
  for (let page = 0; page < VIEWER_REPO_PAGE_LIMIT; page += 1) {
    const variables: Record<string, unknown> = after ? { after } : {}
    const data: ViewerReposResponse = await graphqlRequest<ViewerReposResponse>(
      token,
      VIEWER_REPOS_QUERY,
      variables
    )
    const connection: ViewerReposConnection = data.viewer.repositories
    for (const repo of connection.nodes ?? []) {
      if (!repo) continue
      const key = repo.nameWithOwner.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push({
        id: repo.id,
        accountLogin,
        nameWithOwner: repo.nameWithOwner,
        isPrivate: repo.isPrivate,
        updatedAt: repo.updatedAt
      })
    }
    const nextCursor: string | null = connection.pageInfo?.endCursor ?? null
    if (!connection.pageInfo?.hasNextPage || !nextCursor) break
    after = nextCursor
  }
  return out
}


interface CommentNode {
  id: string
  body: string
  url: string
  createdAt: string
  updatedAt: string
  author?: { login: string; avatarUrl: string } | null
}

function toRailComment(node: CommentNode, issueId: string): RailComment {
  return {
    id: node.id,
    issueId,
    authorLogin: node.author?.login ?? 'me',
    authorAvatarUrl: node.author?.avatarUrl ?? '',
    body: node.body,
    url: node.url,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt
  }
}

const COMMENT_SELECTION = `id
              body
              url
              createdAt
              updatedAt
              author {
                login
                avatarUrl
              }`

/** True when `created` cannot be older than the attempt, allowing for clocks that disagree. */
function isSentSince(createdAt: string, attemptIso: string): boolean {
  return Date.parse(createdAt) >= Date.parse(attemptIso) - 60_000
}

function isSameAuthor(author: { login: string } | null | undefined, expected?: string): boolean {
  return !expected || !author?.login || author.login.toLowerCase() === expected.toLowerCase()
}

interface SentCommentOptions {
  expectedAuthorLogin?: string
  createdAfterIso?: string
  deps?: GraphQLRequestDeps
}

/** Looks among the issue's newest comments for one whose creation was never confirmed. */
export async function findSentComments(
  token: string,
  issueId: string,
  body: string,
  opts: SentCommentOptions
): Promise<RailComment[]> {
  const readBack = await graphqlRequest<{
    node?: { comments?: { nodes?: Array<CommentNode | null> } | null } | null
  }>(
    token,
    `query RailConfirmComment($subjectId: ID!) {
      node(id: $subjectId) {
        ... on Issue {
          comments(last: 10) {
            nodes {
              ${COMMENT_SELECTION}
            }
          }
        }
      }
    }`,
    { subjectId: issueId },
    3,
    opts.deps
  )
  const matches = (readBack.node?.comments?.nodes ?? []).filter(
    (c): c is NonNullable<typeof c> =>
      c !== null &&
      c.body === body &&
      isSameAuthor(c.author, opts.expectedAuthorLogin) &&
      isSentSince(c.createdAt, opts.createdAfterIso ?? new Date().toISOString())
  )
  return matches.map((c) => toRailComment(c, issueId))
}

export async function addIssueComment(
  token: string,
  issueId: string,
  body: string,
  opts: SentCommentOptions = {}
): Promise<RailComment> {
  const sent = { ...opts, createdAfterIso: opts.createdAfterIso ?? new Date().toISOString() }
  try {
    const data = await graphqlRequest<{ addComment: { commentEdge: { node: CommentNode } } }>(
      token,
      `mutation RailAddComment($subjectId: ID!, $body: String!) {
        addComment(input: { subjectId: $subjectId, body: $body }) {
          commentEdge {
            node {
              ${COMMENT_SELECTION}
            }
          }
        }
      }`,
      { subjectId: issueId, body },
      1,
      opts.deps
    )
    return toRailComment(data.addComment.commentEdge.node, issueId)
  } catch (err) {
    if (!isUncertainWriteError(err)) throw err
    const found = await findSentComments(token, issueId, body, sent).catch(() => [])
    if (found.length !== 1) throw err
    return found[0]
  }
}

interface PullRequestMergeReceipt {
  id: string
  state: string
  merged: boolean
  mergedAt: string | null
  headRefOid: string
}

export async function mergePullRequest(
  token: string,
  pullRequestId: string,
  mergeMethod: PullRequestMergeMethod,
  expectedHeadOid: string
): Promise<PullRequestMergeReceipt | null> {
  const data = await graphqlRequest<{
    mergePullRequest: { pullRequest: PullRequestMergeReceipt | null } | null
  }>(
    token,
    `mutation RailMergePullRequest($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!, $expectedHeadOid: GitObjectID!) {
      mergePullRequest(input: {
        pullRequestId: $pullRequestId, mergeMethod: $mergeMethod, expectedHeadOid: $expectedHeadOid
      }) {
        pullRequest { id state merged mergedAt headRefOid }
      }
    }`,
    { pullRequestId, mergeMethod, expectedHeadOid },
    1
  )
  return data.mergePullRequest?.pullRequest ?? null
}

export async function fetchIssuesClosedByMerge(
  token: string,
  expected: PullRequestMergeReceipt
): Promise<string[]> {
  const data = await graphqlRequest<{
    node?: (PullRequestMergeReceipt & {
      baseRefName?: string
      repository?: { id: string; defaultBranchRef?: { name: string } | null }
      mergeCommit?: { oid: string } | null
      closingIssuesReferences?: { nodes?: Array<{
        id: string
        state: string
        closedAt: string | null
        timelineItems?: { nodes?: Array<{
          createdAt: string
          closer?: { id?: string; oid?: string; repository?: { id: string } } | null
        } | null> }
      } | null> }
    }) | null
  }>(token, `query RailClosedByMerge($pullRequestId: ID!) {
    node(id: $pullRequestId) {
      ... on PullRequest {
        id state merged mergedAt headRefOid baseRefName
        repository { id defaultBranchRef { name } }
        mergeCommit { oid }
        closingIssuesReferences(first: 15) {
          nodes {
            id state closedAt
            timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
              nodes {
                ... on ClosedEvent {
                  createdAt
                  closer {
                    ... on PullRequest { id }
                    ... on Commit { oid repository { id } }
                  }
                }
              }
            }
          }
        }
      }
    }
  }`, { pullRequestId: expected.id })

  const pr = data.node
  const defaultBranch = pr?.repository?.defaultBranchRef?.name
  if (!pr?.merged || pr.state !== 'MERGED' || pr.id !== expected.id ||
      pr.mergedAt !== expected.mergedAt || pr.headRefOid !== expected.headRefOid ||
      !defaultBranch || pr.baseRefName !== defaultBranch) return []

  return (pr.closingIssuesReferences?.nodes ?? []).flatMap((issue) => {
    const event = issue?.timelineItems?.nodes?.[0]
    const closer = event?.closer
    if (!issue?.id || issue.state !== 'CLOSED' || !issue.closedAt ||
        event?.createdAt !== issue.closedAt || !closer) return []
    const closedByMerge = closer.id === pr.id ||
      (pr.mergeCommit?.oid && closer.oid === pr.mergeCommit.oid &&
        closer.repository?.id === pr.repository?.id)
    return closedByMerge ? [issue.id] : []
  })
}

export async function markPullRequestReady(token: string, pullRequestId: string): Promise<void> {
  await graphqlRequest(
    token,
    `mutation RailMarkReady($pullRequestId: ID!) {
      markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
        pullRequest {
          id
          isDraft
        }
      }
    }`,
    { pullRequestId }
  )
}

export async function fetchRepoPullRequests(
  token: string,
  accountLogin: string,
  repoNameWithOwner: string
): Promise<RailPullRequest[]> {
  const parts = repoNameWithOwner.trim().split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return []
  const [owner, name] = parts

  interface RepoPrResponse {
    repository: {
      pullRequests?: {
        nodes?: Array<{
          id: string
          number: number
          title: string
          body?: string | null
          url: string
          state: 'OPEN' | 'CLOSED' | 'MERGED'
          isDraft: boolean
          mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
          mergeStateStatus?: string | null
          headRefName: string
          headRefOid?: string
          baseRefName: string
          additions: number
          deletions: number
          changedFiles: number
          reviewDecision?: string | null
          createdAt: string
          updatedAt: string
          mergedAt?: string | null
          author?: { login?: string | null; avatarUrl?: string | null } | null
          closingIssuesReferences?: {
            nodes?: Array<{
              id: string
              number: number
              title: string
              state: 'OPEN' | 'CLOSED'
              url: string
              repository?: { nameWithOwner?: string | null } | null
            } | null>
          } | null
          commits?: {
            nodes?: Array<{
              commit?: {
                message?: string | null
                author?: {
                  email?: string | null
                  name?: string | null
                  user?: { login?: string | null } | null
                } | null
                statusCheckRollup?: {
                  state?: RailPullRequest['checksState']
                } | null
              } | null
            } | null>
          } | null
        } | null>
      } | null
    } | null
  }

  const data = await graphqlRequest<RepoPrResponse>(
    token,
    `query RailPullRequests($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        pullRequests(first: 30, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            id
            number
            title
            body
            url
            state
            isDraft
            mergeable
            mergeStateStatus
            headRefName
            headRefOid
            baseRefName
            additions
            deletions
            changedFiles
            reviewDecision
            createdAt
            updatedAt
            mergedAt
            author {
              login
              avatarUrl
            }
            closingIssuesReferences(first: 15) {
              nodes {
                id
                number
                title
                state
                url
                repository {
                  nameWithOwner
                }
              }
            }
            commits(last: 1) {
              nodes {
                commit {
                  message
                  author {
                    email
                    name
                    user {
                      login
                    }
                  }
                  statusCheckRollup {
                    state
                  }
                }
              }
            }
          }
        }
      }
    }`,
    { owner, name }
  )

  const nodes = data.repository?.pullRequests?.nodes ?? []
  const out: RailPullRequest[] = []
  for (const pr of nodes) {
    if (!pr || !pr.id) continue
    const lastCommit = pr.commits?.nodes?.[0]?.commit
    const checksState = lastCommit?.statusCheckRollup?.state ?? null
    const commits: CommitAttributionSignal[] = lastCommit
      ? [
          {
            message: lastCommit.message,
            authorEmail: lastCommit.author?.email,
            authorName: lastCommit.author?.name,
            authorLogin: lastCommit.author?.user?.login
          }
        ]
      : []
    const agentSessions = extractAgentSessionsFromSignals({
      chunks: pr.body ? [pr.body] : [],
      botLogins: [pr.author?.login],
      commits
    })
    const closingIssues: PullRequestClosingIssueRef[] = (
      pr.closingIssuesReferences?.nodes ?? []
    )
      .filter((ci): ci is NonNullable<typeof ci> => Boolean(ci && ci.id))
      .map((ci) => ({
        id: ci.id,
        number: Number(ci.number),
        title: ci.title,
        state: ci.state,
        url: ci.url,
        repoNameWithOwner: ci.repository?.nameWithOwner ?? repoNameWithOwner
      }))

    out.push({
      id: pr.id,
      accountLogin,
      repoNameWithOwner,
      number: Number(pr.number),
      title: pr.title,
      body: pr.body ?? '',
      url: pr.url,
      state: pr.state,
      isDraft: Boolean(pr.isDraft),
      mergeable: pr.mergeable ?? 'UNKNOWN',
      mergeStateStatus: pr.mergeStateStatus ?? null,
      headRefName: pr.headRefName ?? '',
      headRefOid: pr.headRefOid ?? null,
      baseRefName: pr.baseRefName ?? '',
      additions: Number(pr.additions) || 0,
      deletions: Number(pr.deletions) || 0,
      changedFiles: Number(pr.changedFiles) || 0,
      reviewDecision: pr.reviewDecision ?? null,
      checksState,
      authorLogin: pr.author?.login ?? 'github',
      authorAvatarUrl: pr.author?.avatarUrl ?? '',
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      mergedAt: pr.mergedAt ?? null,
      closingIssues,
      agentSessions
    })
  }
  return out
}
