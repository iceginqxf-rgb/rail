import type { RunningAppInfo } from './types'

const grokBundleId = 'com.anysphere.sand'
const hosts = [
  { name: 'Grok Bot', bundleId: grokBundleId, pattern: /grok/i },
  { name: 'Antigravity', bundleId: 'com.google.antigravity', pattern: /antigravity/i },
  { name: 'Claude', bundleId: 'com.anthropic.claudefordesktop', pattern: /\bclaude\b/i },
  { name: 'Codex', bundleId: 'com.openai.codex', pattern: /\bcodex\b/i },
  { name: 'ChatGPT', bundleId: 'com.openai.chat', pattern: /\bchatgpt\b/i },
  { name: 'Cursor', bundleId: 'com.todesktop.230313mzl4w4u92', pattern: /^cursor\b/i }
]

// Keep the original identity for watch/activate, even when the localized name differs.
// Stable sorting preserves the helper's visible/active ordering within each group.
export function dockTargets(apps: readonly RunningAppInfo[], query = '') {
  const needle = query.trim().toLowerCase()
  return apps
    .map((app) => {
      const id = app.bundleId.toLowerCase()
      const host = hosts.find((h) => h.bundleId === id) ?? hosts.find((h) => h.pattern.test(app.name))
      const rank = id === grokBundleId ? 0 : host?.bundleId === grokBundleId ? 1 : host ? 2 : 3
      return { app, hostName: host?.name, rank }
    })
    .filter(({ app, hostName }) =>
      [app.name, app.bundleId, hostName].some((term) => term?.toLowerCase().includes(needle))
    )
    .sort((a, b) => a.rank - b.rank)
}
