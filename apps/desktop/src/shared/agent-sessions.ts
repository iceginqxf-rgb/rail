import type {
  AgentProviderId,
  AgentSession,
  AgentSessionStatus,
  RailComment,
  RailIssue,
  RailTimelineEvent
} from './types'

export const AGENT_PROVIDER_META: Record<
  AgentProviderId,
  { label: string; aliases: string[] }
> = {
  amp: { label: 'Amp', aliases: ['amp', 'ampcode'] },
  claude: { label: 'Claude Code', aliases: ['claude', 'claude-code', 'claudecode', 'anthropic'] },
  codex: { label: 'Codex', aliases: ['codex', 'openai-codex', 'openai'] },
  cursor: { label: 'Cursor', aliases: ['cursor', 'cursor-agent'] },
  devin: { label: 'Devin', aliases: ['devin', 'cognition'] },
  copilot: { label: 'Copilot', aliases: ['copilot', 'github-copilot', 'githubcopilot'] },
  antigravity: { label: 'Antigravity', aliases: ['antigravity', 'agy'] },
  gemini: { label: 'Gemini CLI', aliases: ['gemini', 'gemini-cli', 'geminicli'] },
  opencode: { label: 'OpenCode', aliases: ['opencode', 'open-code'] },
  windsurf: { label: 'Windsurf', aliases: ['windsurf', 'codeium'] },
  cline: { label: 'Cline', aliases: ['cline'] },
  roocode: { label: 'Roo Code', aliases: ['roocode', 'roo-code', 'roo'] },
  kiro: { label: 'Kiro', aliases: ['kiro'] },
  trae: { label: 'Trae', aliases: ['trae'] },
  goose: { label: 'Goose', aliases: ['goose', 'codename-goose'] },
  manus: { label: 'Manus', aliases: ['manus'] },
  hermes: {
    label: 'Hermes',
    aliases: ['hermes', 'hermes-agent', 'hermesagent', 'nous-hermes']
  },
  factory: {
    label: 'Factory',
    aliases: ['factory', 'factory-ai', 'droid', 'factory-droid']
  },
  generic: { label: 'Agent', aliases: ['agent', 'generic'] }
}

const ALIAS_TO_PROVIDER = new Map<string, AgentProviderId>()
for (const [id, meta] of Object.entries(AGENT_PROVIDER_META) as Array<
  [AgentProviderId, { label: string; aliases: string[] }]
>) {
  for (const alias of meta.aliases) {
    ALIAS_TO_PROVIDER.set(alias.toLowerCase(), id)
  }
}

const ALLOWED_URL_PROTOCOLS = new Set([
  'https:',
  'http:',
  'amp:',
  'amp-macos:',
  'cursor:',
  'windsurf:',
  'antigravity:',
  'claude:',
  'vscode:',
  'hermes:',
  'factory:'
])

export function normalizeAgentProvider(raw: string | undefined | null): AgentProviderId {
  if (!raw || typeof raw !== 'string') return 'generic'
  const cleaned = raw.trim().toLowerCase().replace(/[\s_]+/g, '-')
  return ALIAS_TO_PROVIDER.get(cleaned) ?? 'generic'
}

export function sanitizeAgentUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    return ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? trimmed : null
  } catch {
    return null
  }
}

function normalizeStatus(raw: unknown): AgentSessionStatus | null {
  if (typeof raw !== 'string') return null
  const val = raw.trim().toLowerCase()
  if (val === 'running' || val === 'active' || val === 'in_progress') return 'running'
  if (val === 'idle' || val === 'waiting' || val === 'paused') return 'idle'
  if (val === 'review' || val === 'in_review' || val === 'for_review') return 'review'
  if (val === 'done' || val === 'completed' || val === 'finished') return 'done'
  return null
}

const STRUCTURED_COMMENT_RE = /<!--\s*rail:agent\s+([\s\S]*?)-->/gi

const URL_MATCHERS: Array<{ provider: AgentProviderId; regex: RegExp }> = [
  {
    provider: 'amp',
    regex: /https:\/\/ampcode\.com\/(?:threads|spaces)\/[A-Za-z0-9_-]+/g
  },
  {
    provider: 'claude',
    regex: /https:\/\/claude\.ai\/code\/[A-Za-z0-9_/-]+/g
  },
  {
    provider: 'codex',
    regex: /https:\/\/chatgpt\.com\/codex\/tasks\/[A-Za-z0-9_-]+/g
  },
  {
    provider: 'cursor',
    regex: /https:\/\/cursor\.com\/agents\/[A-Za-z0-9_-]+/g
  },
  {
    provider: 'devin',
    regex: /https:\/\/app\.devin\.ai\/sessions\/[A-Za-z0-9_-]+/g
  },
  {
    provider: 'copilot',
    regex: /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tasks\/[A-Za-z0-9_-]+/g
  },
  {
    provider: 'factory',
    regex: /https:\/\/app\.factory\.ai\/(?:sessions|droids|tasks)\/[A-Za-z0-9_-]+/g
  }
]

function sessionDedupKey(
  session: Pick<AgentSession, 'provider' | 'label' | 'url' | 'sessionId'>
): string {
  if (session.url) return `url:${session.url}`
  if (session.sessionId) return `sid:${session.provider}:${session.sessionId.trim()}`
  if (session.provider === 'generic') {
    return `prov:generic:${session.label.trim().toLowerCase()}`
  }
  return `prov:${session.provider}`
}

function buildStructuredSession(raw: unknown): AgentSession | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const rawProvider =
    typeof obj.provider === 'string'
      ? obj.provider
      : typeof obj.agent === 'string'
        ? obj.agent
        : undefined
  const provider = normalizeAgentProvider(rawProvider)
  const customLabel =
    typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : null
  const fallbackRawLabel =
    provider === 'generic' && rawProvider?.trim() ? rawProvider.trim() : null
  const label = customLabel ?? fallbackRawLabel ?? AGENT_PROVIDER_META[provider].label
  const hasRawUrl = typeof obj.url === 'string' && obj.url.trim().length > 0
  const url = sanitizeAgentUrl(obj.url)
  const sessionId =
    typeof obj.session === 'string' && obj.session.trim()
      ? obj.session.trim()
      : typeof obj.sessionId === 'string' && obj.sessionId.trim()
        ? obj.sessionId.trim()
        : null
  const space =
    typeof obj.space === 'string' && obj.space.trim() ? obj.space.trim() : null
  const status = normalizeStatus(obj.status)

  if (hasRawUrl && !url && !sessionId) {
    return null
  }
  if (!url && !sessionId && provider === 'generic' && !customLabel && !fallbackRawLabel) {
    return null
  }

  return {
    provider,
    label,
    url,
    sessionId,
    space,
    status,
    source: 'structured'
  }
}

export function extractAgentSessions(input: string | string[]): AgentSession[] {
  const chunks = Array.isArray(input) ? input : [input]
  const structuredByKey = new Map<string, { session: AgentSession; order: number }>()
  const knownStructuredUrls = new Set<string>()
  const urlSessions: AgentSession[] = []
  const seenFallbackUrls = new Set<string>()
  let seq = 0

  for (const text of chunks) {
    if (!text) continue

    STRUCTURED_COMMENT_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = STRUCTURED_COMMENT_RE.exec(text)) !== null) {
      const payload = m[1].trim()
      if (!payload) continue
      try {
        const parsed: unknown = JSON.parse(payload)
        const items = Array.isArray(parsed) ? parsed : [parsed]
        for (const item of items) {
          const session = buildStructuredSession(item)
          if (!session) continue
          const key = sessionDedupKey(session)
          structuredByKey.set(key, { session, order: seq++ })
          if (session.url) knownStructuredUrls.add(session.url)
        }
      } catch {
        // Ignore malformed structured metadata comments
      }
    }
  }

  for (const text of chunks) {
    if (!text) continue
    for (const matcher of URL_MATCHERS) {
      matcher.regex.lastIndex = 0
      const matches = text.match(matcher.regex)
      if (!matches) continue
      for (const rawUrl of matches) {
        const url = sanitizeAgentUrl(rawUrl)
        if (!url || knownStructuredUrls.has(url) || seenFallbackUrls.has(url)) continue
        seenFallbackUrls.add(url)
        urlSessions.push({
          provider: matcher.provider,
          label: AGENT_PROVIDER_META[matcher.provider].label,
          url,
          sessionId: extractSessionIdFromUrl(url),
          status: null,
          source: 'url'
        })
      }
    }
  }

  const structuredList = Array.from(structuredByKey.values())
    .sort((a, b) => {
      const aRunning = a.session.status === 'running' ? 0 : 1
      const bRunning = b.session.status === 'running' ? 0 : 1
      if (aRunning !== bRunning) return aRunning - bRunning
      return b.order - a.order
    })
    .map((entry) => entry.session)

  return [...structuredList, ...urlSessions]
}

export interface CommitAttributionSignal {
  message?: string | null
  authorEmail?: string | null
  authorName?: string | null
  authorLogin?: string | null
}

export interface AgentAttributionSignals {
  chunks: string[]
  botLogins?: Array<string | null | undefined>
  commits?: CommitAttributionSignal[]
}

const BOT_LOGIN_TO_PROVIDER: Record<string, AgentProviderId> = {
  'factory-droid[bot]': 'factory',
  'factory-droid': 'factory',
  'droid[bot]': 'factory',
  'factory-ai[bot]': 'factory',
  'claude[bot]': 'claude',
  'claude-code[bot]': 'claude',
  'anthropic[bot]': 'claude',
  'copilot-swe-agent[bot]': 'copilot',
  'github-copilot[bot]': 'copilot',
  'copilot[bot]': 'copilot',
  'devin-ai-integration[bot]': 'devin',
  'devin[bot]': 'devin',
  'openai-codex[bot]': 'codex',
  'codex[bot]': 'codex',
  'chatgpt-codex-connector[bot]': 'codex',
  'cursor[bot]': 'cursor',
  'cursor-agent[bot]': 'cursor',
  'cursoragent[bot]': 'cursor',
  'amp[bot]': 'amp',
  'ampcode[bot]': 'amp',
  'hermes-agent[bot]': 'hermes',
  'hermes[bot]': 'hermes',
  'gemini-code-assist[bot]': 'gemini',
  'windsurf[bot]': 'windsurf',
  'codeium[bot]': 'windsurf',
  'opencode[bot]': 'opencode',
  'antigravity[bot]': 'antigravity'
}

export function detectAgentFromBotLogin(login: string | null | undefined): AgentProviderId | null {
  if (!login || typeof login !== 'string') return null
  const normalized = login.trim().toLowerCase()
  if (!normalized) return null
  return BOT_LOGIN_TO_PROVIDER[normalized] ?? null
}

export function detectAgentFromCommitAuthor(
  author: CommitAttributionSignal
): AgentProviderId | null {
  const fromLogin = detectAgentFromBotLogin(author.authorLogin)
  if (fromLogin) return fromLogin

  const email = (author.authorEmail ?? '').trim().toLowerCase()
  const name = (author.authorName ?? '').trim().toLowerCase()
  const nameAsBot = detectAgentFromBotLogin(name)
  if (nameAsBot) return nameAsBot

  if (
    email.includes('factory.ai') ||
    email.includes('factory-droid[bot]@users.noreply.github.com') ||
    name === 'factory droid' ||
    name === 'factory-droid'
  ) {
    return 'factory'
  }
  if (
    email === 'noreply@anthropic.com' ||
    email === 'claude@anthropic.com' ||
    (email.endsWith('@anthropic.com') && name.includes('claude'))
  ) {
    return 'claude'
  }
  if (email === 'codex@openai.com' || (email.includes('@openai.com') && name.includes('codex'))) {
    return 'codex'
  }
  if (
    email.includes('copilot@github.com') ||
    email.includes('copilot-swe-agent') ||
    email.includes('github-copilot')
  ) {
    return 'copilot'
  }
  if (email === 'cursoragent@cursor.com' || email === 'cursor@cursor.com') {
    return 'cursor'
  }
  if (email.includes('devin-ai-integration[bot]') || email === 'devin@cognition.ai') {
    return 'devin'
  }
  if (email === 'amp@ampcode.com' || (name === 'amp' && email.includes('ampcode.com'))) {
    return 'amp'
  }
  if (email === 'hermes@nousresearch.com' || email.includes('hermes-agent')) {
    return 'hermes'
  }
  if (email === 'windsurf@codeium.com') {
    return 'windsurf'
  }
  if (email.includes('gemini-code-assist') || email.includes('gemini-cli')) {
    return 'gemini'
  }
  if (email.includes('opencode.ai')) {
    return 'opencode'
  }
  if (email === 'goose@block.xyz') {
    return 'goose'
  }

  return null
}

const TRAILER_LINE_RE = /^(?:co-authored-by|signed-off-by)\s*:\s*(.+)$/i
const GENERATED_FOOTER_MATCHERS: Array<{ provider: AgentProviderId; regex: RegExp }> = [
  { provider: 'claude', regex: /generated\s+(?:with|by)\s+\[?claude\s+code\]?/i },
  { provider: 'factory', regex: /generated\s+(?:with|by)\s+\[?factory(?:\s+droid|\s+ai)?\]?/i },
  { provider: 'codex', regex: /generated\s+(?:with|by)\s+\[?codex\]?/i },
  { provider: 'cursor', regex: /generated\s+(?:with|by)\s+\[?cursor\]?/i },
  { provider: 'amp', regex: /generated\s+(?:with|by)\s+\[?amp\]?/i },
  { provider: 'hermes', regex: /generated\s+(?:with|by)\s+\[?hermes(?:\s+agent)?\]?/i },
  { provider: 'antigravity', regex: /generated\s+(?:with|by)\s+\[?antigravity\]?/i }
]

export function extractAgentProvidersFromTextSignals(text: string): AgentProviderId[] {
  if (!text) return []
  const providers: AgentProviderId[] = []
  const seen = new Set<AgentProviderId>()
  const push = (provider: AgentProviderId | null): void => {
    if (!provider || provider === 'generic' || seen.has(provider)) return
    seen.add(provider)
    providers.push(provider)
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    const trailerMatch = line.match(TRAILER_LINE_RE)
    if (trailerMatch) {
      const value = trailerMatch[1].trim()
      const emailMatch = value.match(/^([^<]*?)\s*<([^>]+)>/)
      const authorName = emailMatch ? emailMatch[1].trim() : value
      const authorEmail = emailMatch ? emailMatch[2].trim() : ''
      let detected = detectAgentFromCommitAuthor({
        authorName,
        authorEmail,
        authorLogin: authorName
      })
      if (!detected) {
        const lower = value.toLowerCase()
        if (lower.includes('factory-droid')) detected = 'factory'
        else if (lower.includes('noreply@anthropic.com') || /\bclaude\b/.test(lower)) detected = 'claude'
        else if (lower.includes('cursoragent@cursor.com')) detected = 'cursor'
        else if (lower.includes('copilot-swe-agent')) detected = 'copilot'
        else if (lower.includes('devin-ai-integration')) detected = 'devin'
        else if (lower.includes('codex@openai.com')) detected = 'codex'
        else if (lower.includes('amp@ampcode.com')) detected = 'amp'
        else if (lower.includes('hermes-agent')) detected = 'hermes'
      }
      push(detected)
    }

    for (const matcher of GENERATED_FOOTER_MATCHERS) {
      if (matcher.regex.test(line)) {
        push(matcher.provider)
      }
    }
  }

  return providers
}

export function extractAgentSessionsFromSignals(signals: AgentAttributionSignals): AgentSession[] {
  const base = extractAgentSessions(signals.chunks)
  const knownProviders = new Set<AgentProviderId>(base.map((s) => s.provider))
  const passive: AgentSession[] = []

  const pushPassive = (
    provider: AgentProviderId | null,
    source: 'bot' | 'trailer'
  ): void => {
    if (!provider || provider === 'generic' || knownProviders.has(provider)) return
    knownProviders.add(provider)
    passive.push({
      provider,
      label: AGENT_PROVIDER_META[provider].label,
      url: null,
      status: null,
      source
    })
  }

  for (const login of signals.botLogins ?? []) {
    pushPassive(detectAgentFromBotLogin(login), 'bot')
  }

  for (const commit of signals.commits ?? []) {
    pushPassive(detectAgentFromCommitAuthor(commit), 'bot')
    if (commit.message) {
      for (const p of extractAgentProvidersFromTextSignals(commit.message)) {
        pushPassive(p, 'trailer')
      }
    }
  }

  for (const chunk of signals.chunks) {
    if (!chunk) continue
    for (const p of extractAgentProvidersFromTextSignals(chunk)) {
      pushPassive(p, 'trailer')
    }
  }

  return [...base, ...passive]
}

export function extractCommentAgentSessions(
  comment: Pick<RailComment, 'body' | 'authorLogin'>
): AgentSession[] {
  return extractAgentSessionsFromSignals({
    chunks: [comment.body],
    botLogins: [comment.authorLogin]
  })
}

export function correlateCloseEventsWithComments(
  events: RailTimelineEvent[],
  comments: RailComment[],
  windowMs = 15_000
): RailTimelineEvent[] {
  const commentCandidates: Array<{
    authorLogin: string
    ts: number
    sessions: AgentSession[]
  }> = []

  for (const comment of comments) {
    const ts = Date.parse(comment.createdAt)
    if (!Number.isFinite(ts)) continue
    const sessions =
      comment.agentSessions && comment.agentSessions.length > 0
        ? comment.agentSessions
        : extractCommentAgentSessions(comment)
    const qualifyingSessions = sessions.filter(
      (s) => s.status === 'done' || s.source === 'bot'
    )
    if (qualifyingSessions.length === 0) continue
    commentCandidates.push({
      authorLogin: comment.authorLogin.trim().toLowerCase(),
      ts,
      sessions: qualifyingSessions
    })
  }

  if (commentCandidates.length === 0) return events

  return events.map((ev) => {
    if (ev.kind !== 'closed') return ev
    const evTs = Date.parse(ev.createdAt)
    if (!Number.isFinite(evTs)) return ev

    const evActor = ev.actorLogin.trim().toLowerCase()
    let best: { diff: number; sessions: AgentSession[] } | null = null
    for (const candidate of commentCandidates) {
      if (candidate.authorLogin !== evActor) continue
      const diff = Math.abs(candidate.ts - evTs)
      if (diff <= windowMs && (!best || diff < best.diff)) {
        best = { diff, sessions: candidate.sessions }
      }
    }
    if (!best) return ev

    const merged = mergeAgentSessions(ev.agentSessions ?? [], best.sessions)
    return merged.length > 0 ? { ...ev, agentSessions: merged } : ev
  })
}

export function mergeAgentSessions(
  primary: AgentSession[],
  secondary: AgentSession[]
): AgentSession[] {
  if (secondary.length === 0) return primary
  const seenBuckets = new Set<string>(
    primary.map((s) =>
      s.provider === 'generic' ? `generic:${s.label.trim().toLowerCase()}` : s.provider
    )
  )
  const merged = [...primary]
  for (const session of secondary) {
    const bucket =
      session.provider === 'generic'
        ? `generic:${session.label.trim().toLowerCase()}`
        : session.provider
    if (seenBuckets.has(bucket)) continue
    seenBuckets.add(bucket)
    merged.push(session)
  }
  return merged
}

function extractSessionIdFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname.split('/').filter(Boolean)
    const last = segments[segments.length - 1]
    return last || null
  } catch {
    return null
  }
}

export function parseCachedAgentSessions(
  issue: Pick<RailIssue, 'body' | 'agentSessionsJson'>
): AgentSession[] {
  if (typeof issue.agentSessionsJson === 'string') {
    try {
      const parsed: unknown = JSON.parse(issue.agentSessionsJson)
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is AgentSession =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as AgentSession).provider === 'string' &&
            typeof (item as AgentSession).label === 'string'
        )
      }
    } catch {
      // fall back to extracting from body
    }
  }
  return extractAgentSessions(issue.body)
}

export function formatAgentSessionTitle(session: AgentSession): string {
  const id = session.sessionId ?? (session.url ? extractSessionIdFromUrl(session.url) : null)
  if (id) {
    const shortId = id.length > 22 ? `${id.slice(0, 18)}…` : id
    return `${session.label} · ${shortId}`
  }
  if (session.space) {
    return `${session.label} · ${session.space}`
  }
  return session.label
}

/** Select up to `maxVisible` distinct agent providers for side-by-side badges and fold extras into `+N`. */
export function selectDisplayAgentBadges(
  sessions: AgentSession[],
  maxVisible = 2
): { visible: AgentSession[]; extraCount: number } {
  if (sessions.length === 0 || maxVisible <= 0) {
    return { visible: [], extraCount: sessions.length }
  }
  const visible: AgentSession[] = []
  const seenBuckets = new Set<string>()
  for (const s of sessions) {
    const bucket =
      s.provider === 'generic' ? `generic:${s.label.trim().toLowerCase()}` : s.provider
    if (seenBuckets.has(bucket)) continue
    seenBuckets.add(bucket)
    visible.push(s)
    if (visible.length >= maxVisible) break
  }
  return {
    visible,
    extraCount: Math.max(0, sessions.length - visible.length)
  }
}
