import { describe, expect, it } from 'vitest'
import {
  UncertainGitHubWriteError,
  classifyGitHubError,
  isRetryableUserError,
  stripIpcErrorPrefix
} from '../src/shared/error-messages'
import {
  MESSAGES,
  resolveUserErrorMessageKey,
  translate,
  type ResolvedLanguage
} from '../src/renderer/src/i18n/core'

describe('error-messages & user-facing formatting', () => {
  it('strips Electron IPC wrapper prefixes cleanly', () => {
    const raw =
      "Error invoking remote method 'rail:check-workflow-sync': Error: fetch failed"
    expect(stripIpcErrorPrefix(raw)).toBe('fetch failed')
  })

  it('classifies transient network, rate limit, auth, scope, and server errors', () => {
    expect(classifyGitHubError('fetch failed')).toBe('network')
    expect(
      classifyGitHubError(
        "Error invoking remote method 'rail:setup-workflow-sync': TypeError: fetch failed"
      )
    ).toBe('network')
    expect(classifyGitHubError('request to https://api.github.com failed: ECONNRESET')).toBe(
      'network'
    )
    expect(classifyGitHubError('AbortError: The operation was aborted due to timeout')).toBe(
      'network'
    )
    expect(classifyGitHubError('HTTP 429: API rate limit exceeded')).toBe('rate_limit')
    expect(classifyGitHubError('HTTP 401: Bad credentials')).toBe('auth_expired')
    expect(
      classifyGitHubError(
        "Cannot write .github/workflows/rail-project-sync.yml (HTTP 404). Ensure your GitHub token has the 'workflow' scope."
      )
    ).toBe('workflow_scope')
    expect(classifyGitHubError('gh secret set exited with code 1')).toBe('gh_cli')
    expect(classifyGitHubError('HTTP 403: Resource not accessible by integration')).toBe('permission')
    expect(classifyGitHubError('HTTP 404: Not Found')).toBe('not_found')
    expect(classifyGitHubError('HTTP 502: Bad Gateway')).toBe('server')
    expect(classifyGitHubError('something unexpected happened')).toBe('unknown')
  })

  it('classifies uncertain writes ahead of network/server patterns and marks them non-retryable', () => {
    const err = new UncertainGitHubWriteError('graphql_mutation', 'fetch failed / HTTP 502')
    expect(classifyGitHubError(err.message)).toBe('uncertain_write')
    expect(
      classifyGitHubError(`Error invoking remote method 'rail:create-project': Error: ${err.message}`)
    ).toBe('uncertain_write')
    expect(isRetryableUserError(err.message)).toBe(false)
    expect(isRetryableUserError('fetch failed')).toBe(true)

    for (const ctx of ['workflow_setup', 'account_sync', 'mutation'] as const) {
      const key = resolveUserErrorMessageKey(err.message, ctx)
      expect(key).toBe('error.uncertainWrite')
      expect(translate('zh-CN', key)).toBe('提交结果未确认，请先检查 GitHub')
      expect(translate('en-US', key)).toBe(
        'Submission outcome unconfirmed. Please check GitHub first.'
      )
    }
  })

  it('resolves polished zh and en messages without leaking raw technical logs', () => {
    const samples: Array<{
      raw: string
      context: 'workflow_check' | 'workflow_setup' | 'account_sync'
      expectedKey: keyof typeof MESSAGES
    }> = [
      { raw: 'fetch failed', context: 'workflow_check', expectedKey: 'error.wfCheck.network' },
      { raw: 'HTTP 429', context: 'workflow_check', expectedKey: 'error.wfCheck.rateLimit' },
      {
        raw: 'Ensure your token has workflow scope',
        context: 'workflow_setup',
        expectedKey: 'error.wfSetup.workflowScope'
      },
      {
        raw: 'Failed to invoke gh CLI: ENOENT',
        context: 'workflow_setup',
        expectedKey: 'error.wfSetup.ghCli'
      },
      { raw: 'ECONNRESET', context: 'account_sync', expectedKey: 'error.sync.network' },
      { raw: 'HTTP 503', context: 'account_sync', expectedKey: 'error.sync.server' },
      { raw: 'mystery boom', context: 'account_sync', expectedKey: 'error.sync.unknown' }
    ]

    const langs: ResolvedLanguage[] = ['zh-CN', 'en-US']
    for (const s of samples) {
      const key = resolveUserErrorMessageKey(s.raw, s.context)
      expect(key).toBe(s.expectedKey)
      for (const lang of langs) {
        const text = translate(lang, key)
        expect(text.trim().length).toBeGreaterThan(0)
        expect(text).not.toMatch(/fetch failed|ECONNRESET|Error invoking remote method/i)
      }
    }
  })
})
