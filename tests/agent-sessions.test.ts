import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'
import {
  correlateCloseEventsWithComments,
  detectAgentFromBotLogin,
  extractAgentSessions,
  extractAgentSessionsFromSignals,
  extractCommentAgentSessions,
  formatAgentSessionTitle,
  mergeAgentSessions,
  normalizeAgentProvider,
  parseCachedAgentSessions,
  sanitizeAgentUrl,
  selectDisplayAgentBadges
} from '../src/shared/agent-sessions'
import type { RailComment, RailIssue, RailTimelineEvent } from '../src/shared/types'

describe('agent-sessions', () => {
  it('normalizes provider aliases and falls back to generic cleanly', () => {
    expect(normalizeAgentProvider('amp')).toBe('amp')
    expect(normalizeAgentProvider('claude-code')).toBe('claude')
    expect(normalizeAgentProvider('Claude Code')).toBe('claude')
    expect(normalizeAgentProvider('openai_codex')).toBe('codex')
    expect(normalizeAgentProvider('github-copilot')).toBe('copilot')
    expect(normalizeAgentProvider('agy')).toBe('antigravity')
    expect(normalizeAgentProvider('hermes')).toBe('hermes')
    expect(normalizeAgentProvider('hermes-agent')).toBe('hermes')
    expect(normalizeAgentProvider('factory')).toBe('factory')
    expect(normalizeAgentProvider('factory-ai')).toBe('factory')
    expect(normalizeAgentProvider('droid')).toBe('factory')
    expect(normalizeAgentProvider('unknown-bot')).toBe('generic')
  })

  it('sanitizes agent URLs against unsafe protocols', () => {
    expect(sanitizeAgentUrl('https://ampcode.com/threads/T-123')).toBe(
      'https://ampcode.com/threads/T-123'
    )
    expect(sanitizeAgentUrl('amp://threads/T-123')).toBe('amp://threads/T-123')
    expect(sanitizeAgentUrl('cursor://agent/abc')).toBe('cursor://agent/abc')
    expect(sanitizeAgentUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeAgentUrl('data:text/html,hi')).toBeNull()
  })

  it('extracts structured metadata across mainstream agents and lets newer comments update status', () => {
    const body = [
      'Implement login flow',
      '<!-- rail:agent {"provider":"amp","session":"T-100","url":"https://ampcode.com/threads/T-100","status":"running"} -->',
      '<!-- rail:agent {"provider":"claude-code","session":"cc-1","url":"https://claude.ai/code/session_abc","status":"idle"} -->',
      '<!-- rail:agent {"provider":"my-custom-bot","session":"cb-9","label":"CustomBot"} -->',
      '<!-- rail:agent {not valid json} -->',
      '<!-- rail:agent {"provider":"codex","url":"javascript:alert(1)"} -->'
    ].join('\n')

    const comments = [
      'Updated progress:\n<!-- rail:agent {"provider":"amp","session":"T-100","url":"https://ampcode.com/threads/T-100","status":"done"} -->',
      'Dispatching Codex:\n<!-- rail:agent {"provider":"codex","session":"cx-2","url":"https://chatgpt.com/codex/tasks/task_123","status":"running"} -->'
    ]

    const sessions = extractAgentSessions([body, ...comments])

    // Running session appears first, followed by newer structured updates
    expect(sessions[0]).toMatchObject({
      provider: 'codex',
      label: 'Codex',
      sessionId: 'cx-2',
      status: 'running',
      source: 'structured'
    })

    const amp = sessions.find((s) => s.provider === 'amp')
    expect(amp).toMatchObject({
      provider: 'amp',
      label: 'Amp',
      sessionId: 'T-100',
      status: 'done',
      source: 'structured'
    })

    const claude = sessions.find((s) => s.provider === 'claude')
    expect(claude).toMatchObject({
      provider: 'claude',
      label: 'Claude Code',
      url: 'https://claude.ai/code/session_abc',
      status: 'idle'
    })

    const custom = sessions.find((s) => s.provider === 'generic')
    expect(custom).toMatchObject({
      provider: 'generic',
      label: 'CustomBot',
      sessionId: 'cb-9',
      url: null
    })

    const badCodex = sessions.find((s) => s.provider === 'codex' && s.url === null)
    expect(badCodex).toBeUndefined()
  })

  it('falls back to zero-config URL matching and deduplicates against structured metadata', () => {
    const body = [
      '<!-- rail:agent {"provider":"amp","url":"https://ampcode.com/threads/T-200","status":"running"} -->',
      'Thread: https://ampcode.com/threads/T-200',
      'Ref Cursor: https://cursor.com/agents/bc-1234',
      'Ref Devin: https://app.devin.ai/sessions/dev-999',
      'Ref Factory: https://app.factory.ai/sessions/fac-777'
    ].join('\n')

    const sessions = extractAgentSessions(body)
    expect(sessions).toHaveLength(4)
    expect(sessions.map((s) => s.provider)).toEqual(['amp', 'cursor', 'devin', 'factory'])
    expect(sessions[0].source).toBe('structured')
    expect(sessions[1].source).toBe('url')
    expect(sessions[3].source).toBe('url')
    expect(formatAgentSessionTitle(sessions[1])).toBe('Cursor · bc-1234')
    expect(formatAgentSessionTitle(sessions[3])).toBe('Factory · fac-777')
  })

  it('keeps Hermes creator and Factory developer sessions distinct without URLs and selects side-by-side badges', () => {
    const body = '<!-- rail:agent {"provider":"hermes","status":"idle"} -->'
    const comments = [
      '<!-- rail:agent {"provider":"factory","status":"running"} -->',
      '<!-- rail:agent {"provider":"custom-planner","label":"PlannerBot"} -->',
      '<!-- rail:agent {"provider":"custom-qa","label":"QABot"} -->'
    ]
    const sessions = extractAgentSessions([body, ...comments])

    // Running Factory comes first, followed by Planner/QA generics (non-overwriting) and Hermes
    expect(sessions[0]).toMatchObject({ provider: 'factory', label: 'Factory', status: 'running' })
    expect(sessions.some((s) => s.provider === 'hermes' && s.label === 'Hermes')).toBe(true)
    expect(sessions.some((s) => s.provider === 'generic' && s.label === 'PlannerBot')).toBe(true)
    expect(sessions.some((s) => s.provider === 'generic' && s.label === 'QABot')).toBe(true)

    // Side-by-side badge selection: up to 2 distinct providers, deduplicating same provider
    const pair = selectDisplayAgentBadges([
      { provider: 'factory', label: 'Factory', url: null, status: 'running', source: 'structured' },
      { provider: 'hermes', label: 'Hermes', url: null, status: 'idle', source: 'structured' }
    ])
    expect(pair.visible.map((s) => s.provider)).toEqual(['factory', 'hermes'])
    expect(pair.extraCount).toBe(0)

    const sameProvider = selectDisplayAgentBadges([
      { provider: 'amp', label: 'Amp', url: 'https://ampcode.com/threads/T-1', source: 'structured' },
      { provider: 'amp', label: 'Amp', url: 'https://ampcode.com/threads/T-2', source: 'structured' }
    ])
    expect(sameProvider.visible).toHaveLength(1)
    expect(sameProvider.extraCount).toBe(1)

    const threeDistinct = selectDisplayAgentBadges([
      { provider: 'factory', label: 'Factory', url: null, status: 'running', source: 'structured' },
      { provider: 'hermes', label: 'Hermes', url: null, status: 'idle', source: 'structured' },
      { provider: 'codex', label: 'Codex', url: null, status: 'done', source: 'structured' }
    ])
    expect(threeDistinct.visible.map((s) => s.provider)).toEqual(['factory', 'hermes'])
    expect(threeDistinct.extraCount).toBe(1)
  })

  it('parses cached JSON when present or falls back to body parsing', () => {
    const withCache: Pick<RailIssue, 'body' | 'agentSessionsJson'> = {
      body: '',
      agentSessionsJson: JSON.stringify([
        {
          provider: 'copilot',
          label: 'Copilot',
          url: 'https://github.com/org/repo/tasks/t-1',
          status: 'review',
          source: 'structured'
        }
      ])
    }
    expect(parseCachedAgentSessions(withCache)).toHaveLength(1)
    expect(parseCachedAgentSessions(withCache)[0].provider).toBe('copilot')

    const withoutCache: Pick<RailIssue, 'body' | 'agentSessionsJson'> = {
      body: 'https://ampcode.com/threads/T-333'
    }
    expect(parseCachedAgentSessions(withoutCache)[0].provider).toBe('amp')
  })

  it('detects GitHub Bot logins accurately without matching human usernames', () => {
    expect(detectAgentFromBotLogin('factory-droid[bot]')).toBe('factory')
    expect(detectAgentFromBotLogin('copilot-swe-agent[bot]')).toBe('copilot')
    expect(detectAgentFromBotLogin('devin-ai-integration[bot]')).toBe('devin')
    expect(detectAgentFromBotLogin('claude[bot]')).toBe('claude')
    expect(detectAgentFromBotLogin('hermes-agent[bot]')).toBe('hermes')
    expect(detectAgentFromBotLogin('claude-dev')).toBeNull()
    expect(detectAgentFromBotLogin('alice')).toBeNull()
  })

  it('extracts passive agent signals from trailers, footers, and bot authors without overriding structured sessions', () => {
    const sessions = extractAgentSessionsFromSignals({
      chunks: [
        '<!-- rail:agent {"provider":"hermes","status":"idle"} -->\nFix sync',
        'Summary\n\nCo-authored-by: factory-droid[bot] <factory-droid[bot]@users.noreply.github.com>',
        'Patch\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nGenerated with [Claude Code]'
      ],
      botLogins: ['copilot-swe-agent[bot]', 'hermes-agent[bot]'],
      commits: [
        {
          message: 'feat: polish sync\n\nCo-Authored-By: Cursor <cursoragent@cursor.com>',
          authorEmail: 'dev@example.com',
          authorName: 'Alice',
          authorLogin: 'alice'
        }
      ]
    })

    expect(sessions.find((s) => s.provider === 'hermes')).toMatchObject({
      provider: 'hermes',
      source: 'structured',
      status: 'idle'
    })
    expect(sessions.find((s) => s.provider === 'factory')).toMatchObject({
      provider: 'factory',
      source: 'trailer'
    })
    expect(sessions.find((s) => s.provider === 'claude')).toMatchObject({
      provider: 'claude',
      source: 'trailer'
    })
    expect(sessions.find((s) => s.provider === 'copilot')).toMatchObject({
      provider: 'copilot',
      source: 'bot'
    })
    expect(sessions.find((s) => s.provider === 'cursor')).toMatchObject({
      provider: 'cursor',
      source: 'trailer'
    })
    expect(sessions.filter((s) => s.provider === 'claude')).toHaveLength(1)
    expect(sessions.filter((s) => s.provider === 'hermes')).toHaveLength(1)
  })

  it('merges primary and secondary agent sessions without duplicates', () => {
    const merged = mergeAgentSessions(
      [{ provider: 'hermes', label: 'Hermes', url: null, status: 'running', source: 'structured' }],
      [
        { provider: 'hermes', label: 'Hermes', url: null, status: null, source: 'bot' },
        { provider: 'factory', label: 'Factory', url: null, status: null, source: 'trailer' }
      ]
    )
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ provider: 'hermes', source: 'structured', status: 'running' })
    expect(merged[1]).toMatchObject({ provider: 'factory', source: 'trailer' })
  })

  it('extracts per-comment agent sessions from markers, URLs, trailers, and bot logins', () => {
    expect(
      extractCommentAgentSessions({
        authorLogin: 'alice',
        body: 'Done!\n\n<!-- rail:agent {"provider":"codex","status":"running","session":"cx-10"} -->'
      })
    ).toMatchObject([
      { provider: 'codex', label: 'Codex', status: 'running', sessionId: 'cx-10', source: 'structured' }
    ])

    expect(
      extractCommentAgentSessions({
        authorLogin: 'claude[bot]',
        body: 'Review looks good\nhttps://ampcode.com/threads/T-55\n\nGenerated with [Factory Droid]'
      }).map((s) => ({ provider: s.provider, source: s.source }))
    ).toEqual([
      { provider: 'amp', source: 'url' },
      { provider: 'claude', source: 'bot' },
      { provider: 'factory', source: 'trailer' }
    ])

    expect(
      extractCommentAgentSessions({
        authorLogin: 'alice',
        body: 'LGTM, ship it!'
      })
    ).toEqual([])
  })

  it('correlates closed events with same-actor done or bot comments within 15s', () => {
    const baseComment = (overrides: Partial<RailComment>): RailComment => ({
      id: 'C_1',
      issueId: 'I_1',
      authorLogin: 'alice',
      authorAvatarUrl: '',
      body: '',
      url: '',
      createdAt: '2026-12-08T01:00:00Z',
      updatedAt: '2026-12-08T01:00:00Z',
      ...overrides
    })

    const baseEvent = (overrides: Partial<RailTimelineEvent>): RailTimelineEvent => ({
      id: 'E_1',
      kind: 'closed',
      actorLogin: 'alice',
      actorAvatarUrl: '',
      summary: 'closed as completed',
      createdAt: '2026-12-08T01:00:05Z',
      ...overrides
    })

    const comments: RailComment[] = [
      baseComment({
        id: 'C_done',
        authorLogin: 'alice',
        createdAt: '2026-12-08T01:00:02Z',
        body: 'Closing\n\n<!-- rail:agent {"provider":"antigravity","status":"done","session":"agy-1"} -->'
      }),
      baseComment({
        id: 'C_running',
        authorLogin: 'bob',
        createdAt: '2026-12-08T02:00:02Z',
        body: 'Still working\n\n<!-- rail:agent {"provider":"claude","status":"running"} -->'
      }),
      baseComment({
        id: 'C_far',
        authorLogin: 'charlie',
        createdAt: '2026-12-08T03:00:00Z',
        body: 'Done earlier\n\n<!-- rail:agent {"provider":"codex","status":"done"} -->'
      })
    ]

    const events: RailTimelineEvent[] = [
      baseEvent({ id: 'E_match', actorLogin: 'Alice', createdAt: '2026-12-08T01:00:05Z' }),
      baseEvent({ id: 'E_running_ignored', actorLogin: 'bob', createdAt: '2026-12-08T02:00:05Z' }),
      baseEvent({ id: 'E_outside_window', actorLogin: 'charlie', createdAt: '2026-12-08T03:00:30Z' }),
      baseEvent({
        id: 'E_bot_dedup',
        actorLogin: 'factory-droid[bot]',
        createdAt: '2026-12-08T04:00:05Z',
        agentSessions: [
          { provider: 'factory', label: 'Factory', url: null, status: null, source: 'bot' }
        ]
      }),
      baseEvent({
        id: 'E_reopened',
        kind: 'reopened',
        actorLogin: 'alice',
        createdAt: '2026-12-08T01:00:03Z'
      })
    ]

    const commentsWithBot = [
      ...comments,
      baseComment({
        id: 'C_bot',
        authorLogin: 'factory-droid[bot]',
        createdAt: '2026-12-08T04:00:04Z',
        body: 'Merged and closed'
      })
    ]

    const result = correlateCloseEventsWithComments(events, commentsWithBot)
    expect(result[0].agentSessions).toMatchObject([
      { provider: 'antigravity', status: 'done', sessionId: 'agy-1' }
    ])
    expect(result[1].agentSessions).toBeUndefined()
    expect(result[2].agentSessions).toBeUndefined()
    expect(result[3].agentSessions).toHaveLength(1)
    expect(result[3].agentSessions?.[0].provider).toBe('factory')
    expect(result[4].agentSessions).toBeUndefined()
  })
})

describe('RailDatabase comment-aware agent session caching', () => {
  let tmpDir: string
  let db: RailDatabase

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'rail-agent-db-'))
    db = new RailDatabase(join(tmpDir, 'rail.db'))
    await db.init()
  })

  afterEach(() => {
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('updates cached agentSessionsJson when comments are replaced or updated', () => {
    const issue: RailIssue = {
      projectItemId: 'PVTI_1',
      issueId: 'I_1',
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'alice/demo',
      number: 1,
      title: 'Test issue',
      body: 'No link in body yet',
      url: 'https://github.com/alice/demo/issues/1',
      state: 'OPEN',
      stateReason: null,
      statusOptionId: null,
      statusName: 'In Progress',
      priorityOptionId: null,
      priorityName: null,
      parentIssueId: null,
      subIssuesTotal: 0,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      agentSessionsJson: '[]',
      updatedAt: '2026-12-04T00:00:00Z',
      pendingSync: false
    }

    db.replaceProjectIssues('PVT_1', [issue])
    expect(parseCachedAgentSessions(db.listIssues()[0])).toHaveLength(0)

    db.replaceIssueComments('I_1', [
      {
        id: 'C_1',
        issueId: 'I_1',
        authorLogin: 'alice',
        authorAvatarUrl: '',
        body: '<!-- rail:agent {"provider":"antigravity","session":"agy-7","status":"running"} -->',
        url: 'https://github.com/alice/demo/issues/1#issuecomment-1',
        createdAt: '2026-12-04T01:00:00Z',
        updatedAt: '2026-12-04T01:00:00Z'
      }
    ])

    const updated = db.listIssues()[0]
    const parsed = parseCachedAgentSessions(updated)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      provider: 'antigravity',
      label: 'Antigravity',
      sessionId: 'agy-7',
      status: 'running'
    })
  })
})
