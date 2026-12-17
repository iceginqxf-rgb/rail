export type GitHubErrorCategory =
  | 'network'
  | 'rate_limit'
  | 'auth_expired'
  | 'workflow_scope'
  | 'permission'
  | 'not_found'
  | 'server'
  | 'gh_cli'
  | 'unknown'

export type WorkflowSyncErrorContext = 'workflow_check' | 'workflow_setup'
export type UserErrorContext = WorkflowSyncErrorContext | 'account_sync'

const IPC_ERROR_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i

export function stripIpcErrorPrefix(raw: string): string {
  return raw.replace(IPC_ERROR_PREFIX_RE, '').trim()
}

export function classifyGitHubError(raw: string | null | undefined): GitHubErrorCategory {
  if (!raw || typeof raw !== 'string') return 'unknown'
  const cleaned = stripIpcErrorPrefix(raw)
  if (!cleaned) return 'unknown'

  if (
    /workflow['"]?\s+scope/i.test(cleaned) ||
    /Cannot write \.github\/workflows\//i.test(cleaned) ||
    /creating or updating a workflow/i.test(cleaned)
  ) {
    return 'workflow_scope'
  }

  if (/Failed to invoke gh CLI|gh secret set exited/i.test(cleaned)) {
    return 'gh_cli'
  }

  if (
    /\b429\b|rate limit|secondary rate|abuse detection|API rate limit exceeded/i.test(cleaned)
  ) {
    return 'rate_limit'
  }

  if (
    /\bHTTP\s*401\b|\b401\s+Unauthorized\b|Bad credentials|Requires authentication|No token available|token.*expired/i.test(
      cleaned
    )
  ) {
    return 'auth_expired'
  }

  if (
    /fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|UND_ERR_|socket hang up|AbortError|\bnetwork\b|\bTLS\b|\bSSL\b|timeout|timed out/i.test(
      cleaned
    )
  ) {
    return 'network'
  }

  if (
    /\bHTTP\s*403\b|\b403\s+Forbidden\b|Resource not accessible|insufficient.*scope|\bForbidden\b/i.test(
      cleaned
    )
  ) {
    return 'permission'
  }

  if (/\bHTTP\s*404\b|\bNot Found\b/i.test(cleaned)) {
    return 'not_found'
  }

  if (
    /\bHTTP\s*50[0234]\b|Bad Gateway|Service Unavailable|Internal Server Error|Gateway Time-?out/i.test(
      cleaned
    )
  ) {
    return 'server'
  }

  return 'unknown'
}
