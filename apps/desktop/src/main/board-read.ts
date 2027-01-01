import { extractAgentSessionsFromSignals, type CommitAttributionSignal } from '../shared/agent-sessions'
import type { IssueBlockerRef, ProjectField, RailIssue } from '../shared/types'
import { GitHubGraphQLError, graphqlRequest } from './github-graphql'

/**
 * How much of each card to read. GitHub bills lists nested inside a list, so per 100 cards:
 * `index` is 1 point, `lean` about 4 (comments, labels, assignees, blockers) and `full` about 11
 * (also the linked PRs and their commits, used to recognise agents).
 */
export type BoardDetail = 'index' | 'lean' | 'full'

export interface BoardSource {
  id: string
  accountLogin: string
  statusFieldId: string | null
  priorityFieldId: string | null
  statusFieldName?: string
  priorityFieldName?: string
}

export interface BoardRead {
  statusField?: ProjectField
  /** The project's own `updatedAt`, taken before its first card was read. */
  updatedAt: string | null
  /** False when cards were added or moved between pages, so a card missing here proves nothing. */
  complete: boolean
  issues: RailIssue[]
}

interface SingleSelectValue {
  name?: string
  optionId?: string
}

interface IssueNode {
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
}

type Card = Pick<
  RailIssue,
  | 'projectItemId'
  | 'projectId'
  | 'accountLogin'
  | 'statusOptionId'
  | 'priorityOptionId'
  | 'priorityName'
  | 'updatedAt'
> & { statusName: string | null }

const PR_ATTRIBUTION_SELECTION = `closedByPullRequestsReferences(first: 5) {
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

const DEPENDENCY_SELECTION = `blockedBy(first: 100) {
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

const ISSUE_SUMMARY_SELECTION = `id
  number
  title
  url
  state
  stateReason
  updatedAt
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
  }`

const ISSUE_CONTENT_SELECTION = `body
  author {
    login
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
  }`

/** Richest first; a server that lacks a field falls back to the next one. */
function issueSelections(detail: BoardDetail): string[] {
  if (detail === 'index') return [ISSUE_SUMMARY_SELECTION]
  const base = `${ISSUE_SUMMARY_SELECTION}\n  ${ISSUE_CONTENT_SELECTION}`
  const withDependencies = `${base}\n  ${DEPENDENCY_SELECTION}`
  const fallbacks = [withDependencies, base]
  return detail === 'full'
    ? [`${withDependencies}\n  ${PR_ATTRIBUTION_SELECTION}`, ...fallbacks]
    : fallbacks
}

/** Runs `request` with the richest selection the server accepts, and remembers which one worked. */
function createSelectionFallback(selections: string[]) {
  let index = 0
  return async <T>(request: (selection: string) => Promise<T>): Promise<T> => {
    for (;;) {
      try {
        return await request(selections[index])
      } catch (err) {
        const isSchemaFallbackCandidate =
          err instanceof GitHubGraphQLError && !err.isRateLimit && err.status === 200
        if (!isSchemaFallbackCandidate || index === selections.length - 1) throw err
        index++
      }
    }
  }
}

function toRailIssue(card: Card, c: IssueNode): RailIssue {
  const repoNameWithOwner = c.repository?.nameWithOwner ?? ''
  const recentComments = c.comments?.nodes ?? []
  const chunks = [c.body ?? '', ...recentComments.map((n) => n?.body ?? '').filter(Boolean)]
  const botLogins = [c.author?.login, ...recentComments.map((n) => n?.author?.login)]
  const commits: CommitAttributionSignal[] = []
  for (const pr of c.closedByPullRequestsReferences?.nodes ?? []) {
    if (!pr) continue
    if (pr.body) chunks.push(pr.body)
    if (pr.author?.login) botLogins.push(pr.author.login)
    for (const node of pr.commits?.nodes ?? []) {
      const commit = node?.commit
      if (!commit) continue
      commits.push({
        message: commit.message,
        authorEmail: commit.author?.email,
        authorName: commit.author?.name,
        authorLogin: commit.author?.user?.login
      })
    }
  }

  const blockedBy: IssueBlockerRef[] = (c.blockedBy?.nodes ?? [])
    .filter((b): b is NonNullable<typeof b> => Boolean(b && b.id && typeof b.number === 'number'))
    .map((b) => ({
      id: b.id!,
      number: Number(b.number),
      title: b.title ?? '',
      state: b.state ?? 'OPEN',
      url: b.url ?? '',
      repoNameWithOwner: b.repository?.nameWithOwner ?? repoNameWithOwner
    }))
  const blockersKnown =
    Array.isArray(c.blockedBy?.nodes) &&
    c.blockedBy.nodes.length === blockedBy.length &&
    c.blockedBy.pageInfo?.hasNextPage === false

  return {
    projectItemId: card.projectItemId,
    issueId: c.id ?? '',
    projectId: card.projectId,
    accountLogin: card.accountLogin,
    repoId: c.repository?.id ?? '',
    repoNameWithOwner,
    number: c.number ?? 0,
    title: c.title ?? '',
    body: c.body ?? '',
    url: c.url ?? '',
    state: c.state ?? 'OPEN',
    stateReason: c.stateReason ?? null,
    statusOptionId: card.statusOptionId,
    statusName:
      card.statusName ??
      (c.state !== 'CLOSED' ? 'Todo' : c.stateReason === 'NOT_PLANNED' ? 'Canceled' : 'Done'),
    priorityOptionId: card.priorityOptionId,
    priorityName: card.priorityName,
    parentIssueId: c.parent?.id ?? null,
    subIssuesTotal: c.subIssuesSummary?.total ?? 0,
    subIssuesCompleted: c.subIssuesSummary?.completed ?? 0,
    commentsCount: c.comments?.totalCount ?? 0,
    labelsJson: JSON.stringify((c.labels?.nodes ?? []).filter(Boolean)),
    assigneesJson: JSON.stringify((c.assignees?.nodes ?? []).filter(Boolean)),
    agentSessionsJson: JSON.stringify(extractAgentSessionsFromSignals({ chunks, botLogins, commits })),
    blockedByJson: JSON.stringify(blockersKnown ? blockedBy : null),
    updatedAt: c.updatedAt ?? card.updatedAt,
    pendingSync: false
  }
}

/** Reads every issue on a board. With `index`, only the summary fields of each issue are real. */
export async function readBoard(
  token: string,
  board: BoardSource,
  detail: BoardDetail
): Promise<BoardRead> {
  type SelectionField = Pick<ProjectField, 'id' | 'name'> & { options?: ProjectField['options'] }
  interface BoardResponse {
    node: {
      updatedAt?: string
      fields?: { nodes: Array<Partial<SelectionField> | null> }
      items?: {
        totalCount?: number
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: Array<{
          id: string
          updatedAt: string
          status?: SingleSelectValue | null
          priority?: SingleSelectValue | null
          content: IssueNode | null
        } | null>
      }
    } | null
  }

  const withSelection = createSelectionFallback(issueSelections(detail))
  const issues: RailIssue[] = []
  // Asking for the two fields by name avoids a nested list per card, which GitHub bills per card.
  let catalog: ProjectField | undefined
  let statusField = board.statusFieldName ?? 'Status'
  let priorityField = board.priorityFieldName ?? 'Priority'
  let updatedAt: string | null = null
  let seen = 0
  let total: number | null = null
  let cursor: string | null = null

  for (;;) {
    const firstPage = cursor === null
    const data: BoardResponse = await withSelection((selection) =>
      graphqlRequest<BoardResponse>(
        token,
        `query ${detail === 'index' ? 'RailBoardIndex' : 'RailBoard'}($projectId: ID!, $cursor: String, $statusField: String!, $priorityField: String!) {
          node(id: $projectId) {
            ... on ProjectV2 {
              ${
                firstPage
                  ? `updatedAt
              fields(first: 50) {
                nodes {
                  ... on ProjectV2SingleSelectField {
                    id
                    name
                    options { id name color description }
                  }
                }
              }`
                  : ''
              }
              items(first: 100, after: $cursor) {
                totalCount
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  id
                  updatedAt
                  status: fieldValueByName(name: $statusField) {
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      optionId
                    }
                  }
                  priority: fieldValueByName(name: $priorityField) {
                    ... on ProjectV2ItemFieldSingleSelectValue {
                      name
                      optionId
                    }
                  }
                  content {
                    __typename
                    ... on Issue {
                      ${selection}
                    }
                  }
                }
              }
            }
          }
        }`,
        { projectId: board.id, cursor, statusField, priorityField }
      )
    )

    const items = data.node?.items
    // Not the same as an empty board, which must not wipe the cards we have.
    if (!items) throw new GitHubGraphQLError('GitHub returned no board for this project')

    // A field renamed on GitHub would read as empty for every card: pick up its new name first.
    if (firstPage) {
      const fields = (data.node?.fields?.nodes ?? []).filter(
        (f): f is SelectionField => Boolean(f?.id && f.name)
      )
      const selectField = (fieldId: string | null, defaultName: string) =>
        fields.find(f => f.id === fieldId) ?? fields.find(f => f.name.toLowerCase() === defaultName)
      const status = selectField(board.statusFieldId, 'status')
      const nextStatus = status?.name ?? statusField
      const nextPriority = selectField(board.priorityFieldId, 'priority')?.name ?? priorityField
      if (nextStatus !== statusField || nextPriority !== priorityField) {
        statusField = nextStatus
        priorityField = nextPriority
        continue
      }
      if (Array.isArray(status?.options)) {
        catalog = { id: status.id, name: status.name, projectId: board.id, dataType: 'SINGLE_SELECT', options: status.options }
      }
      updatedAt = data.node?.updatedAt ?? null
    }

    seen += items.nodes.length
    total = items.totalCount ?? null
    for (const item of items.nodes) {
      if (!item?.content?.id || item.content.__typename !== 'Issue') continue
      issues.push(
        toRailIssue(
          {
            projectItemId: item.id,
            projectId: board.id,
            accountLogin: board.accountLogin,
            statusOptionId: item.status?.optionId ?? null,
            statusName: item.status?.name || null,
            priorityOptionId: item.priority?.optionId ?? null,
            priorityName: item.priority?.name ?? null,
            updatedAt: item.updatedAt
          },
          item.content
        )
      )
    }

    if (!items.pageInfo.hasNextPage) break
    cursor = items.pageInfo.endCursor
  }

  return { statusField: catalog, updatedAt, complete: cursor === null || total === null || total === seen, issues }
}

/**
 * Reads the content of up to 100 issues whose cards are already known. Issues that no longer
 * exist, or that this token cannot see, are left out.
 */
export async function readIssueContents(
  token: string,
  cards: RailIssue[],
  detail: Exclude<BoardDetail, 'index'>
): Promise<RailIssue[]> {
  const data = await createSelectionFallback(issueSelections(detail))((selection) =>
    graphqlRequest<{ nodes: Array<IssueNode | null> }>(
      token,
      `query RailIssueContents($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Issue {
            ${selection}
          }
        }
      }`,
      { ids: [...new Set(cards.map((c) => c.issueId))] }
    )
  )
  const contentById = new Map(
    (data.nodes ?? []).flatMap((n) => (n?.id ? [[n.id, n] as const] : []))
  )
  return cards.flatMap((card) => {
    const content = contentById.get(card.issueId)
    return content ? [toRailIssue(card, content)] : []
  })
}
