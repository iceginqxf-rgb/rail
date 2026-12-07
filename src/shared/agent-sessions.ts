import type { AgentProviderId, AgentSession, AgentSessionStatus, RailIssue } from './types'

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
