import { classifyGitHubError, isUncertainWriteError } from '../shared/error-messages'
import { isCompletedStatus, normalizeStatusKey } from '../shared/helpers'
import type { OutboxRecord } from '../shared/types'
import { isTemporaryId, type RailDatabase } from './db'
import {
  addIssueComment,
  createIssueInProject,
  fetchUserNodeId,
  findSentComments,
  findSentIssues,
  updateIssueAssignees,
  updateIssueContent,
  updateIssueStatusAndState,
  updateProjectItemSingleSelect,
  type CreatedIssue
} from './github-graphql'

/** Rejections in a row before Rail stops sending a write and asks what to do with it. */
export const MAX_WRITE_ATTEMPTS = 5

interface StatusWrite {
  projectId: string
  projectItemId: string
  issueId: string
  statusFieldId: string | null
  statusOptionId: string | null
  /** The state GitHub has now, or null when an earlier attempt may have changed it. */
  prevState: 'OPEN' | 'CLOSED' | null
  nextState: 'OPEN' | 'CLOSED'
  nextStateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
}

interface PriorityWrite {
  projectId: string
  projectItemId: string
  priorityFieldId: string | null
  priorityOptionId: string | null
}

interface CreateIssueWrite {
  tempProjectItemId: string
  tempIssueId: string
  projectId: string
  repoId: string
  title: string
  body: string
  parentIssueId: string | null
  statusFieldId: string | null
  statusOptionId: string | null
  statusName: string
  priorityFieldId: string | null
  priorityOptionId: string | null
  /** Set once GitHub created the issue, so a later step that fails never creates it again. */
  created?: CreatedIssue
}

interface CommentWrite {
  tempId: string
  issueId: string
  body: string
}

/** True while a write refers to an issue that has not been created on GitHub yet. */
export function isWaitingForCreation(op: OutboxRecord): boolean {
  const { projectItemId, issueId, parentIssueId } = JSON.parse(op.payloadJson) as Record<string, unknown>
  return [projectItemId, issueId, parentIssueId].some(isTemporaryId)
}

/** How long to leave an unconfirmed creation before looking for it again. */
export const CONFIRM_AFTER_MS = 2 * 60_000

/** Setting a value again changes nothing, but creating something twice does. */
export function isRepeatable(opType: OutboxRecord['opType']): boolean {
  return opType !== 'create_issue' && opType !== 'add_comment'
}

/** Sends one queued write. Throws when it did not go through, or may not have. */
export async function sendWrite(db: RailDatabase, token: string, op: OutboxRecord): Promise<void> {
  const payload = JSON.parse(op.payloadJson) as unknown
  if (!isRepeatable(op.opType) && !(payload as CreateIssueWrite).created) db.markSending(op.id)
  switch (op.opType) {
    case 'update_status': {
      const write = payload as StatusWrite
      await updateIssueStatusAndState(token, {
        ...write,
        stateChange:
          write.nextState === write.prevState
            ? null
            : { state: write.nextState, reason: write.nextStateReason }
      })
      return
    }
    case 'update_priority': {
      const write = payload as PriorityWrite
      if (!write.priorityFieldId) return
      await updateProjectItemSingleSelect(
        token,
        write.projectId,
        write.projectItemId,
        write.priorityFieldId,
        write.priorityOptionId
      )
      return
    }
    case 'update_assignees': {
      const { issueId, logins } = payload as { issueId: string; logins: string[] }
      const accounts = db.listAccounts()
      const ids: string[] = []
      for (const login of logins) {
        const known = accounts.find((a) => a.login.toLowerCase() === login.toLowerCase())?.nodeId
        const id = known || (await fetchUserNodeId(token, login))
        if (id) ids.push(id)
      }
      await updateIssueAssignees(token, issueId, ids)
      return
    }
    case 'update_issue_content': {
      const { issueId, title, body } = payload as { issueId: string; title?: string; body?: string }
      await updateIssueContent(token, issueId, { title, body })
      return
    }
    case 'create_issue': {
      const write = payload as CreateIssueWrite
      const created = await createIssueInProject(token, {
        repositoryId: write.repoId,
        projectId: write.projectId,
        title: write.title,
        body: write.body,
        parentIssueId: write.parentIssueId,
        expectedAuthorLogin: op.accountLogin,
        createdAfterIso: op.createdAt,
        created: write.created,
        onCreated: (issue) => db.updateOutboxPayload(op.id, { ...write, created: issue })
      })
      adoptIssue(db, op.accountLogin, write, created)
      return
    }
    case 'add_comment': {
      const write = payload as CommentWrite
      const sent = await addIssueComment(token, write.issueId, write.body, {
        expectedAuthorLogin: op.accountLogin,
        createdAfterIso: op.createdAt
      })
      db.finalizeCreatedComment(write.tempId, sent)
    }
  }
}

/**
 * Looks on GitHub for an issue or comment whose creation was never confirmed. `missing` means it
 * was not created, so sending it again cannot make a duplicate.
 */
export async function confirmWrite(
  db: RailDatabase,
  token: string,
  op: OutboxRecord
): Promise<'saved' | 'missing' | 'ambiguous'> {
  const sent = { expectedAuthorLogin: op.accountLogin, createdAfterIso: op.createdAt }
  if (op.opType === 'create_issue') {
    const write = JSON.parse(op.payloadJson) as CreateIssueWrite
    const found = await findSentIssues(token, {
      repositoryId: write.repoId,
      projectId: write.projectId,
      title: write.title,
      body: write.body,
      parentIssueId: write.parentIssueId,
      ...sent
    })
    if (found.length !== 1) return found.length === 0 ? 'missing' : 'ambiguous'
    db.updateOutboxPayload(op.id, { ...write, created: found[0] })
    await sendWrite(db, token, db.getOutboxRecord(op.id)!)
    return 'saved'
  }
  const write = JSON.parse(op.payloadJson) as CommentWrite
  const found = await findSentComments(token, write.issueId, write.body, sent)
  if (found.length !== 1) return found.length === 0 ? 'missing' : 'ambiguous'
  db.finalizeCreatedComment(write.tempId, found[0])
  return 'saved'
}

/**
 * Switches the local card to the real issue and queues its first status and priority. Those are
 * writes of their own, so when one fails the issue is not created a second time.
 */
function adoptIssue(
  db: RailDatabase,
  accountLogin: string,
  write: CreateIssueWrite,
  created: CreatedIssue
): void {
  db.adoptCreatedIssue(
    { projectItemId: write.tempProjectItemId, issueId: write.tempIssueId },
    created
  )
  // An edit made while the issue was being created is already queued and newer.
  const edited = new Set(
    db
      .listOutbox()
      .filter((op) => (JSON.parse(op.payloadJson) as { projectItemId?: string }).projectItemId === created.projectItemId)
      .map((op) => op.opType)
  )
  const card = {
    projectId: write.projectId,
    projectItemId: created.projectItemId,
    issueId: created.issueId
  }
  const closed = isCompletedStatus(write.statusName)
  if (!edited.has('update_status') && (write.statusOptionId || closed)) {
    const status: StatusWrite = {
      ...card,
      statusFieldId: write.statusFieldId,
      statusOptionId: write.statusOptionId,
      prevState: 'OPEN',
      nextState: closed ? 'CLOSED' : 'OPEN',
      nextStateReason: !closed
        ? null
        : normalizeStatusKey(write.statusName) === 'canceled'
          ? 'NOT_PLANNED'
          : 'COMPLETED'
    }
    db.enqueueOutbox(accountLogin, 'update_status', { ...status })
  }
  if (!edited.has('update_priority') && write.priorityOptionId) {
    const priority: PriorityWrite = {
      ...card,
      priorityFieldId: write.priorityFieldId,
      priorityOptionId: write.priorityOptionId
    }
    db.enqueueOutbox(accountLogin, 'update_priority', { ...priority })
  }
}

/** No answer, or a server error: worth trying again later, however often it happens. */
export function isTransientWriteError(err: unknown): boolean {
  if (isUncertainWriteError(err)) return true
  const category = classifyGitHubError(err instanceof Error ? err.message : String(err))
  return category === 'network' || category === 'server'
}
