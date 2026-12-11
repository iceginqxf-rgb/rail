import {
  correlateCloseEventsWithComments,
  extractAgentSessionsFromSignals,
  extractCommentAgentSessions,
  type CommitAttributionSignal
} from '../shared/agent-sessions'
import { isRateLimitMessage } from '../shared/sync-policy'
import { beginGitHubMutation, GitHubRequestDeferred, observeGitHubResponse, runGitHubRequest } from './github-request-gate'
import type {
  AgentSession,
  IssueBlockerRef,
  ProjectField,
  ProjectFieldOption,
  PullRequestClosingIssueRef,
  PullRequestMergeMethod,
  RailComment,
  RailIssue,
  RailLinkedPR,
  RailPullRequest,
  RailTimelineEvent,
  RepoSummary
} from '../shared/types'

const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql'

export class GitHubGraphQLError extends Error {
  status: number
  isRateLimit: boolean
  isSchemaMismatch: boolean
  constructor(
    message: string,
    status = 200,
    opts?: { isRateLimit?: boolean; isSchemaMismatch?: boolean }
  ) {
    super(message)
    this.name = 'GitHubGraphQLError'
    this.status = status
    this.isRateLimit = Boolean(opts?.isRateLimit)
    this.isSchemaMismatch = Boolean(opts?.isSchemaMismatch)
  }
}

function isSchemaFallbackCandidate(error: unknown): boolean {
  return error instanceof GitHubGraphQLError && error.status === 200 &&
    !error.isRateLimit && error.isSchemaMismatch
}

async function graphqlRequest<T>(
  token: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<T> {
  const mutation = query.trimStart().startsWith('mutation')
  for (let attempt = 1; ; attempt++) {
    try {
      return await runGitHubRequest(async () => {
        const rejected = mutation ? beginGitHubMutation() : undefined
        const res = await fetch(GITHUB_GRAPHQL_URL, {
          method: 'POST',
          headers: {
            Authorization: `bearer ${token}`,
            'Content-Type': 'application/json',
            'GraphQL-Features': 'sub_issues',
            'User-Agent': 'Rail-Desktop/0.1.0'
          },
          body: JSON.stringify({ query, variables })
        })

        // Record numeric retry metadata before releasing the account's request slot.
        observeGitHubResponse(res.headers, false)
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          const isRateLimit = isRateLimitMessage(text, res.status)
          if ([400, 401, 403, 404, 429].includes(res.status)) rejected?.()
          const wait = observeGitHubResponse(res.headers, isRateLimit)
          if (wait) throw new GitHubRequestDeferred(wait)
          throw new GitHubGraphQLError(`GitHub API HTTP ${res.status}: ${text}`, res.status, { isRateLimit })
        }

        const json = (await res.json()) as {
          data?: T | null
          errors?: Array<{ message: string; type?: string; extensions?: { code?: string } }>
        }
        if (json.errors?.length) {
          const message = json.errors.map((error) => error.message).join('; ')
          const isRateLimit = json.errors.some((error) => error.type === 'RATE_LIMIT') || isRateLimitMessage(message)
          const isSchemaMismatch = !json.data && json.errors.every((error) =>
            ['undefinedField', 'undefinedType', 'unknownArgument'].includes(error.extensions?.code ?? '') ||
            /cannot query field|does not exist on type|doesn't exist on type|unknown (?:argument|type)/i.test(error.message)
          )
          // A pre-execution validation or rate-limit rejection cannot have applied the write.
          if (isSchemaMismatch || (!json.data && json.errors.every((error) => error.type === 'RATE_LIMIT'))) rejected?.()
          const wait = observeGitHubResponse(res.headers, isRateLimit)
          if (wait) throw new GitHubRequestDeferred(wait)
          throw new GitHubGraphQLError(message, res.status, { isRateLimit, isSchemaMismatch })
        }
        if (!json.data) throw new GitHubGraphQLError('GitHub GraphQL returned empty data', res.status)
        return json.data
      })
    } catch (err) {
      const transient = err instanceof GitHubGraphQLError
        ? [502, 503, 504].includes(err.status) && !err.isRateLimit
        : !(err instanceof GitHubRequestDeferred)
      if (mutation || !transient || attempt >= 2) throw err
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  }
}

export type ProjectChangeHint = Pick<SyncedProjectData, 'id' | 'updatedAt' | 'closed'>

export async function fetchProjectChangeHints(token: string): Promise<ProjectChangeHint[]> {
  const data = await graphqlRequest<{
    viewer: { projectsV2: { nodes: Array<ProjectChangeHint | null> } }
  }>(token, `query {
    viewer { projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { id updatedAt closed }
    } }
  }`)
  return data.viewer.projectsV2.nodes.filter((project) => project !== null)
}

export async function fetchViewer(
  token: string
): Promise<{ id: string; login: string; avatarUrl: string }> {
  const data = await graphqlRequest<{
    viewer: { id: string; login: string; avatarUrl: string }
  }>(
    token,
    `query {
      viewer {
        id
        login
        avatarUrl
      }
    }`
  )
  return data.viewer
}

export interface SyncedProjectData {
  id: string
  number: number
  title: string
  shortDescription: string
  url: string
  closed: boolean
  statusFieldId: string | null
  priorityFieldId: string | null
  updatedAt: string
  fields: ProjectField[]
}

export async function fetchViewerProjects(token: string): Promise<SyncedProjectData[]> {
  const data = await graphqlRequest<{
    viewer: {
      projectsV2: {
        nodes: Array<{
          id: string
          number: number
          title: string
          shortDescription: string | null
          url: string
          closed: boolean
          updatedAt: string
          fields: {
            nodes: Array<{
              id?: string
              name?: string
              dataType?: string
              options?: ProjectFieldOption[]
            } | null>
          }
        } | null>
      }
    }
  }>(
    token,
    `query {
      viewer {
        projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            id
            number
            title
            shortDescription
            url
            closed
            updatedAt
            fields(first: 30) {
              nodes {
                ... on ProjectV2FieldCommon {
                  id
                  name
                  dataType
                }
                ... on ProjectV2SingleSelectField {
                  id
                  name
                  dataType
                  options {
                    id
                    name
                    color
                    description
                  }
                }
              }
            }
          }
        }
      }
    }`
  )

  const projects: SyncedProjectData[] = []
  for (const node of data.viewer.projectsV2.nodes) {
    if (!node) continue
    const fields: ProjectField[] = []
    let statusFieldId: string | null = null
    let priorityFieldId: string | null = null

    for (const f of node.fields.nodes) {
      if (!f || !f.id || !f.name) continue
      const fieldObj: ProjectField = {
        id: f.id,
        projectId: node.id,
        name: f.name,
        dataType: f.dataType ?? 'TEXT',
        options: Array.isArray(f.options) ? f.options : []
      }
      fields.push(fieldObj)

      if (f.name.toLowerCase() === 'status' && f.dataType === 'SINGLE_SELECT') {
        statusFieldId = f.id
      }
      if (f.name.toLowerCase() === 'priority' && f.dataType === 'SINGLE_SELECT') {
        priorityFieldId = f.id
      }
    }

    projects.push({
      id: node.id,
      number: node.number,
      title: node.title,
      shortDescription: node.shortDescription ?? '',
      url: node.url,
      closed: node.closed,
      statusFieldId,
      priorityFieldId,
      updatedAt: node.updatedAt,
      fields
    })
  }

  return projects
}

export async function fetchProjectItems(
  token: string,
  accountLogin: string,
  projectId: string,
  statusFieldId: string | null,
  priorityFieldId: string | null
): Promise<RailIssue[]> {
  const issues: RailIssue[] = []
  let hasNextPage = true
  let cursor: string | null = null

  interface ProjectItemsResponse {
    node: {
      items?: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: Array<{
          id: string
          updatedAt: string
          fieldValues: {
            nodes: Array<{
              name?: string
              optionId?: string
              field?: { id?: string; name?: string } | null
            } | null>
          }
          content: {
            __typename?: string
            id?: string
            number?: number
            title?: string
            body?: string | null
            url?: string
            state?: 'OPEN' | 'CLOSED'
            stateReason?: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
            updatedAt?: string
            author?: { login?: string | null } | null
            repository?: { id: string; nameWithOwner: string }
            parent?: { id: string } | null
            subIssuesSummary?: { total: number; completed: number } | null
            comments?: {
              totalCount: number
              nodes?: Array<{
                body?: string | null
                author?: { login?: string | null } | null
              } | null>
            }
            closedByPullRequestsReferences?: {
              nodes?: Array<{
                url?: string | null
                body?: string | null
                author?: { login?: string | null } | null
                commits?: {
                  nodes?: Array<{
                    commit?: {
                      message?: string | null
                      author?: {
                        email?: string | null
                        name?: string | null
                        user?: { login?: string | null } | null
                      } | null
                    } | null
                  } | null>
                } | null
              } | null>
            } | null
            blockedBy?: {
              pageInfo?: { hasNextPage: boolean }
              nodes?: Array<{
                id?: string
                number?: number
                title?: string
                state?: 'OPEN' | 'CLOSED'
                url?: string
                repository?: { nameWithOwner?: string | null } | null
              } | null>
            } | null
            labels?: { nodes: Array<{ name: string; color: string } | null> }
            assignees?: { nodes: Array<{ login: string; avatarUrl: string } | null> }
          } | null
        } | null>
      }
    } | null
  }

  const prAttributionSelection = `closedByPullRequestsReferences(first: 5) {
                      nodes {
                        url
                        body
                        author {
                          login
                        }
                        commits(last: 5) {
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
                            }
                          }
                        }
                      }
                    }`
  const dependencySelection = `blockedBy(first: 100) {
                      pageInfo { hasNextPage }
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
                    }`
  const optionalSelections = [
    `${prAttributionSelection}
${dependencySelection}`,
    dependencySelection,
    ''
  ]
  let selectionIndex = 0

  while (hasNextPage) {
    const buildQuery = (extraPrSelection: string): string => `query($projectId: ID!, $cursor: String) {
        node(id: $projectId) {
          ... on ProjectV2 {
            items(first: 100, after: $cursor) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                updatedAt
                fieldValues(first: 20) {
                  nodes {
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      optionId
                      field {
                        ... on ProjectV2FieldCommon {
                          id
                          name
                        }
                      }
                    }
                  }
                }
                content {
                  __typename
                  ... on Issue {
                    id
                    number
                    title
                    body
                    url
                    state
                    stateReason
                    updatedAt
                    author {
                      login
                    }
                    repository {
                      id
                      nameWithOwner
                    }
                    parent {
                      id
                    }
                    subIssuesSummary {
                      total
                      completed
                    }
                    comments(last: 5) {
                      totalCount
                      nodes {
                        body
                        author {
                          login
                        }
                      }
                    }
                    ${extraPrSelection}
                    labels(first: 10) {
                      nodes {
                        name
                        color
                      }
                    }
                    assignees(first: 5) {
                      nodes {
                        login
                        avatarUrl
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }`

    let data: ProjectItemsResponse
    for (;;) {
      try {
        data = await graphqlRequest<ProjectItemsResponse>(
          token,
          buildQuery(optionalSelections[selectionIndex]),
          { projectId, cursor }
        )
        break
      } catch (err) {
        if (!isSchemaFallbackCandidate(err) || selectionIndex === optionalSelections.length - 1) throw err
        selectionIndex++
      }
    }

    const items = data.node?.items
    if (!items) break

    for (const item of items.nodes) {
      if (!item || !item.content || item.content.__typename !== 'Issue' || !item.content.id) {
        continue
      }

      const issueId = item.content.id
      const c = item.content
      let statusOptionId: string | null = null
      let statusName = c.state === 'CLOSED' ? (c.stateReason === 'NOT_PLANNED' ? 'Canceled' : 'Done') : 'Todo'
      let priorityOptionId: string | null = null
      let priorityName: string | null = null

      for (const fv of item.fieldValues.nodes) {
        if (!fv || !fv.field?.id) continue
        const fId = fv.field.id
        const fName = (fv.field.name ?? '').toLowerCase()
        if ((statusFieldId && fId === statusFieldId) || fName === 'status') {
          statusOptionId = fv.optionId ?? null
          if (fv.name) statusName = fv.name
        } else if ((priorityFieldId && fId === priorityFieldId) || fName === 'priority') {
          priorityOptionId = fv.optionId ?? null
          priorityName = fv.name ?? null
        }
      }

      const labels = (c.labels?.nodes ?? []).filter((l): l is { name: string; color: string } => Boolean(l))
      const assignees = (c.assignees?.nodes ?? []).filter(
        (a): a is { login: string; avatarUrl: string } => Boolean(a)
      )
      const recentCommentBodies = (c.comments?.nodes ?? [])
        .map((n) => n?.body ?? '')
        .filter(Boolean)
      const botLogins: Array<string | null | undefined> = [
        c.author?.login,
        ...(c.comments?.nodes ?? []).map((n) => n?.author?.login)
      ]
      const prBodies: string[] = []
      const prCommits: CommitAttributionSignal[] = []
      for (const pr of c.closedByPullRequestsReferences?.nodes ?? []) {
        if (!pr) continue
        if (pr.body) prBodies.push(pr.body)
        if (pr.author?.login) botLogins.push(pr.author.login)
        for (const cmNode of pr.commits?.nodes ?? []) {
          const cm = cmNode?.commit
          if (!cm) continue
          prCommits.push({
            message: cm.message,
            authorEmail: cm.author?.email,
            authorName: cm.author?.name,
            authorLogin: cm.author?.user?.login
          })
        }
      }
      const agentSessions = extractAgentSessionsFromSignals({
        chunks: [c.body ?? '', ...recentCommentBodies, ...prBodies],
        botLogins,
        commits: prCommits
      })
      const blockedBy: IssueBlockerRef[] = (c.blockedBy?.nodes ?? [])
        .filter((b): b is NonNullable<typeof b> => Boolean(b && b.id && typeof b.number === 'number'))
        .map((b) => ({
          id: b.id!,
          number: Number(b.number),
          title: b.title ?? '',
          state: b.state ?? 'OPEN',
          url: b.url ?? '',
          repoNameWithOwner: b.repository?.nameWithOwner ?? c.repository?.nameWithOwner ?? ''
        }))

      issues.push({
        projectItemId: item.id,
        issueId,
        projectId,
        accountLogin,
        repoId: c.repository?.id ?? '',
        repoNameWithOwner: c.repository?.nameWithOwner ?? '',
        number: c.number ?? 0,
        title: c.title ?? '',
        body: c.body ?? '',
        url: c.url ?? '',
        state: c.state ?? 'OPEN',
        stateReason: c.stateReason ?? null,
        statusOptionId,
        statusName,
        priorityOptionId,
        priorityName,
        parentIssueId: c.parent?.id ?? null,
        subIssuesTotal: c.subIssuesSummary?.total ?? 0,
        subIssuesCompleted: c.subIssuesSummary?.completed ?? 0,
        commentsCount: c.comments?.totalCount ?? 0,
        labelsJson: JSON.stringify(labels),
        assigneesJson: JSON.stringify(assignees),
        agentSessionsJson: JSON.stringify(agentSessions),
        blockedByJson: JSON.stringify(
          Array.isArray(c.blockedBy?.nodes) && c.blockedBy.nodes.length === blockedBy.length &&
            c.blockedBy.pageInfo?.hasNextPage === false
            ? blockedBy
            : null
        ),
        updatedAt: c.updatedAt ?? item.updatedAt,
        pendingSync: false
      })
    }

    hasNextPage = items.pageInfo.hasNextPage
    cursor = items.pageInfo.endCursor
  }

  return issues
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
}> {
  interface IssueDetailsResponse {
    node: {
      body?: string | null
      createdAt?: string | null
      author?: { login: string; avatarUrl: string } | null
      comments?: {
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

  const buildTimelineQuery = (prSelection: string): string => `query($issueId: ID!) {
        node(id: $issueId) {
          ... on Issue {
            body
            createdAt
            author {
              login
              avatarUrl
            }
            comments(first: 60) {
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

  let data: IssueDetailsResponse
  try {
    data = await graphqlRequest<IssueDetailsResponse>(token, buildTimelineQuery(fullPrSelection), {
      issueId
    })
  } catch (error) {
    if (!isSchemaFallbackCandidate(error)) throw error
    try {
      data = await graphqlRequest<IssueDetailsResponse>(
        token,
        buildTimelineQuery(simplifiedPrSelection),
        { issueId }
      )
    } catch (error) {
      if (!isSchemaFallbackCandidate(error)) throw error
      data = await graphqlRequest<IssueDetailsResponse>(
        token,
        `query($issueId: ID!) {
          node(id: $issueId) {
            ... on Issue {
              body
              createdAt
              author {
                login
                avatarUrl
              }
              comments(first: 60) {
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
        { issueId }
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
    detectedSessions
  }
}

export async function fetchViewerRepos(
  token: string,
  accountLogin: string
): Promise<RepoSummary[]> {
  const data = await graphqlRequest<{
    viewer: {
      repositories: {
        nodes: Array<{
          id: string
          nameWithOwner: string
          isPrivate: boolean
          updatedAt: string
        } | null>
      }
    }
  }>(
    token,
    `query {
      viewer {
        repositories(first: 100, affiliations: [OWNER, COLLABORATOR], orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            id
            nameWithOwner
            isPrivate
            updatedAt
          }
        }
      }
    }`
  )

  return (data.viewer.repositories.nodes ?? [])
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r) => ({
      id: r.id,
      accountLogin,
      nameWithOwner: r.nameWithOwner,
      isPrivate: r.isPrivate,
      updatedAt: r.updatedAt
    }))
}

export async function createProject(
  token: string,
  ownerId: string,
  title: string,
  shortDescription?: string
): Promise<{ id: string; number: number; title: string; url: string }> {
  const created = await graphqlRequest<{
    createProjectV2: {
      projectV2: { id: string; number: number; title: string; url: string }
    }
  }>(
    token,
    `mutation($ownerId: ID!, $title: String!) {
      createProjectV2(input: { ownerId: $ownerId, title: $title }) {
        projectV2 {
          id
          number
          title
          url
        }
      }
    }`,
    { ownerId, title }
  )

  const project = created.createProjectV2.projectV2

  if (shortDescription?.trim()) {
    await graphqlRequest(
      token,
      `mutation($projectId: ID!, $shortDescription: String!) {
        updateProjectV2(input: { projectId: $projectId, shortDescription: $shortDescription }) {
          projectV2 { id }
        }
      }`,
      { projectId: project.id, shortDescription: shortDescription.trim() }
    )
  }

  // Add a standard Priority single-select field so newly created projects match Linear priorities
  await graphqlRequest(
    token,
    `mutation($projectId: ID!) {
      createProjectV2Field(input: {
        projectId: $projectId,
        dataType: SINGLE_SELECT,
        name: "Priority",
        singleSelectOptions: [
          { name: "P0", color: RED, description: "Urgent" },
          { name: "P1", color: ORANGE, description: "High" },
          { name: "P2", color: YELLOW, description: "Medium" },
          { name: "P3", color: GRAY, description: "Low" }
        ]
      }) {
        projectV2Field {
          ... on ProjectV2FieldCommon { id }
        }
      }
    }`,
    { projectId: project.id }
  ).catch(() => {
    // Ignore if field already exists or permission restricted
  })

  return project
}

export async function copyProjectFromTemplate(
  token: string,
  ownerId: string,
  templateProjectId: string,
  title: string,
  shortDescription?: string
): Promise<{ id: string; number: number; title: string; url: string }> {
  const copied = await graphqlRequest<{
    copyProjectV2: {
      projectV2: { id: string; number: number; title: string; url: string }
    }
  }>(
    token,
    `mutation($ownerId: ID!, $projectId: ID!, $title: String!) {
      copyProjectV2(input: {
        ownerId: $ownerId,
        projectId: $projectId,
        title: $title,
        includeDraftIssues: false
      }) {
        projectV2 {
          id
          number
          title
          url
        }
      }
    }`,
    { ownerId, projectId: templateProjectId, title }
  )

  const project = copied.copyProjectV2.projectV2
  if (shortDescription?.trim()) {
    await graphqlRequest(
      token,
      `mutation($projectId: ID!, $shortDescription: String!) {
        updateProjectV2(input: { projectId: $projectId, shortDescription: $shortDescription }) {
          projectV2 { id }
        }
      }`,
      { projectId: project.id, shortDescription: shortDescription.trim() }
    )
  }

  return project
}

export async function createPrivateRepository(
  token: string,
  accountLogin: string,
  name: string,
  description?: string
): Promise<RepoSummary> {
  const data = await graphqlRequest<{
    createRepository: {
      repository: { id: string; nameWithOwner: string; isPrivate: boolean; updatedAt: string }
    }
  }>(
    token,
    `mutation($name: String!, $description: String) {
      createRepository(input: {
        name: $name,
        visibility: PRIVATE,
        description: $description
      }) {
        repository {
          id
          nameWithOwner
          isPrivate
          updatedAt
        }
      }
    }`,
    { name, description: description || 'Backing issue repository created by Rail' }
  )

  const repo = data.createRepository.repository
  return {
    id: repo.id,
    accountLogin,
    nameWithOwner: repo.nameWithOwner,
    isPrivate: repo.isPrivate,
    updatedAt: repo.updatedAt
  }
}

export async function createIssueInProject(
  token: string,
  input: {
    repositoryId: string
    projectId: string
    title: string
    body?: string
    parentIssueId?: string | null
    statusFieldId?: string | null
    statusOptionId?: string | null
    priorityFieldId?: string | null
    priorityOptionId?: string | null
  }
): Promise<{
  issueId: string
  projectItemId: string
  number: number
  url: string
}> {
  const created = await graphqlRequest<{
    createIssue: {
      issue: {
        id: string
        number: number
        url: string
        projectItems: {
          nodes: Array<{ id: string; project: { id: string } } | null>
        }
      }
    }
  }>(
    token,
    `mutation(
      $repositoryId: ID!,
      $title: String!,
      $body: String,
      $parentIssueId: ID,
      $projectV2Ids: [ID!]
    ) {
      createIssue(input: {
        repositoryId: $repositoryId,
        title: $title,
        body: $body,
        parentIssueId: $parentIssueId,
        projectV2Ids: $projectV2Ids
      }) {
        issue {
          id
          number
          url
          projectItems(first: 10) {
            nodes {
              id
              project { id }
            }
          }
        }
      }
    }`,
    {
      repositoryId: input.repositoryId,
      title: input.title,
      body: input.body ?? '',
      parentIssueId: input.parentIssueId || null,
      projectV2Ids: [input.projectId]
    }
  )

  const issue = created.createIssue.issue
  let projectItemId =
    issue.projectItems.nodes.find((n) => n && n.project.id === input.projectId)?.id ?? ''

  if (!projectItemId) {
    const added = await graphqlRequest<{
      addProjectV2ItemById: { item: { id: string } }
    }>(
      token,
      `mutation($projectId: ID!, $contentId: ID!) {
        addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
          item { id }
        }
      }`,
      { projectId: input.projectId, contentId: issue.id }
    )
    projectItemId = added.addProjectV2ItemById.item.id
  }

  if (input.statusFieldId && input.statusOptionId) {
    await updateProjectItemSingleSelect(
      token,
      input.projectId,
      projectItemId,
      input.statusFieldId,
      input.statusOptionId
    )
  }

  if (input.priorityFieldId && input.priorityOptionId) {
    await updateProjectItemSingleSelect(
      token,
      input.projectId,
      projectItemId,
      input.priorityFieldId,
      input.priorityOptionId
    )
  }

  return {
    issueId: issue.id,
    projectItemId,
    number: issue.number,
    url: issue.url
  }
}

export async function updateProjectItemSingleSelect(
  token: string,
  projectId: string,
  itemId: string,
  fieldId: string,
  optionId: string | null
): Promise<void> {
  if (optionId) {
    await graphqlRequest(
      token,
      `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
        updateProjectV2ItemFieldValue(input: {
          projectId: $projectId,
          itemId: $itemId,
          fieldId: $fieldId,
          value: { singleSelectOptionId: $optionId }
        }) {
          projectV2Item { id }
        }
      }`,
      { projectId, itemId, fieldId, optionId }
    )
  } else {
    await graphqlRequest(
      token,
      `mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
        clearProjectV2ItemFieldValue(input: {
          projectId: $projectId,
          itemId: $itemId,
          fieldId: $fieldId
        }) {
          projectV2Item { id }
        }
      }`,
      { projectId, itemId, fieldId }
    )
  }
}

export async function updateIssueContent(
  token: string,
  issueId: string,
  patch: { title?: string; body?: string }
): Promise<void> {
  await graphqlRequest(
    token,
    `mutation($id: ID!, $title: String, $body: String) {
      updateIssue(input: { id: $id, title: $title, body: $body }) {
        issue { id }
      }
    }`,
    { id: issueId, title: patch.title ?? null, body: patch.body ?? null }
  )
}

export async function fetchUserNodeId(token: string, login: string): Promise<string | null> {
  const data = await graphqlRequest<{
    user: { id: string } | null
  }>(
    token,
    `query($login: String!) {
      user(login: $login) {
        id
      }
    }`,
    { login }
  )
  return data.user?.id ?? null
}

export async function updateIssueAssignees(
  token: string,
  issueId: string,
  assigneeIds: string[]
): Promise<void> {
  await graphqlRequest(
    token,
    `mutation($id: ID!, $assigneeIds: [ID!]) {
      updateIssue(input: { id: $id, assigneeIds: $assigneeIds }) {
        issue { id }
      }
    }`,
    { id: issueId, assigneeIds }
  )
}

export async function setIssueState(
  token: string,
  issueId: string,
  state: 'OPEN' | 'CLOSED',
  stateReason?: 'COMPLETED' | 'NOT_PLANNED' | null
): Promise<void> {
  if (state === 'CLOSED') {
    await graphqlRequest(
      token,
      `mutation($issueId: ID!, $stateReason: IssueClosedStateReason) {
        closeIssue(input: { issueId: $issueId, stateReason: $stateReason }) {
          issue { id }
        }
      }`,
      { issueId, stateReason: stateReason ?? 'COMPLETED' }
    )
  } else {
    await graphqlRequest(
      token,
      `mutation($issueId: ID!) {
        reopenIssue(input: { issueId: $issueId }) {
          issue { id }
        }
      }`,
      { issueId }
    )
  }
}

export async function addIssueComment(
  token: string,
  subjectId: string,
  body: string
): Promise<RailComment> {
  const data = await graphqlRequest<{
    addComment: {
      commentEdge: {
        node: {
          id: string
          body: string
          url: string
          createdAt: string
          updatedAt: string
          author?: { login: string; avatarUrl: string } | null
        }
      }
    }
  }>(
    token,
    `mutation($subjectId: ID!, $body: String!) {
      addComment(input: { subjectId: $subjectId, body: $body }) {
        commentEdge {
          node {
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
    }`,
    { subjectId, body }
  )

  const node = data.addComment.commentEdge.node
  return {
    id: node.id,
    issueId: subjectId,
    authorLogin: node.author?.login ?? 'me',
    authorAvatarUrl: node.author?.avatarUrl ?? '',
    body: node.body,
    url: node.url,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt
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
    `mutation($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!, $expectedHeadOid: GitObjectID!) {
      mergePullRequest(input: {
        pullRequestId: $pullRequestId, mergeMethod: $mergeMethod, expectedHeadOid: $expectedHeadOid
      }) {
        pullRequest { id state merged mergedAt headRefOid }
      }
    }`,
    { pullRequestId, mergeMethod, expectedHeadOid }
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
  }>(token, `query($pullRequestId: ID!) {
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
    `mutation($pullRequestId: ID!) {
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
    `query($owner: String!, $name: String!) {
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
