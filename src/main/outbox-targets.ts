import type { OutboxRecord } from '../shared/types'

export const outboundIdFields: Record<OutboxRecord['opType'], readonly string[]> = {
  create_issue: ['repoId', 'projectId', 'parentIssueId', 'statusFieldId', 'statusOptionId', 'priorityFieldId', 'priorityOptionId'],
  add_comment: ['issueId'],
  update_issue_content: ['issueId'],
  update_assignees: ['issueId'],
  update_status: ['issueId', 'projectId', 'projectItemId', 'statusFieldId', 'statusOptionId'],
  update_priority: ['issueId', 'projectId', 'projectItemId', 'priorityFieldId', 'priorityOptionId']
}

export function parseOutboxPayload(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SyntaxError('Invalid queued operation')
  }
  return parsed as Record<string, unknown>
}

export function isTemporaryId(value: unknown): value is `temp-${string}` {
  return typeof value === 'string' && value.startsWith('temp-')
}

export function hasTemporaryTarget(opType: OutboxRecord['opType'], payload: Record<string, unknown>): boolean {
  return outboundIdFields[opType].some((field) => isTemporaryId(payload[field]))
}

export function outboxTargetKeys(
  opType: OutboxRecord['opType'],
  payload: Record<string, unknown>,
  itemIssues: Map<string, string>
): string[] {
  const keys = new Set<string>()
  const itemId = opType === 'create_issue' ? payload.tempProjectItemId : payload.projectItemId
  for (const issueId of [payload.issueId, payload.tempIssueId, payload.parentIssueId]) {
    if (typeof issueId === 'string' && issueId) keys.add(`issue:${issueId}`)
  }
  if (typeof itemId === 'string' && itemId) {
    keys.add(`item:${itemId}`)
    const issueId = itemIssues.get(itemId)
    if (issueId) keys.add(`issue:${issueId}`)
  }
  return [...keys]
}
