import { DISPATCH_TERMINAL_SPECS } from './agent-dispatch'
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

interface DockTarget {
  role: 'ai' | 'terminal' | 'other'
  hostName?: string
  rank: number
}

export function classifyDockTarget(app: Pick<RunningAppInfo, 'bundleId' | 'name'>): DockTarget {
  const id = app.bundleId.toLowerCase()
  const host = hosts.find((h) => h.bundleId === id)
  if (host) return { role: 'ai', hostName: host.name, rank: id === grokBundleId ? 0 : 2 }

  const name = app.name.trim().replace(/\.app$/i, '').toLowerCase()
  const terminal = DISPATCH_TERMINAL_SPECS.find((t) => t.bundleId.toLowerCase() === id)
  if (terminal) return { role: 'terminal', hostName: terminal.label, rank: 3 }

  const byName = hosts.find((h) => h.pattern.test(name))
  if (byName) return { role: 'ai', hostName: byName.name, rank: byName.bundleId === grokBundleId ? 1 : 2 }

  const shell = DISPATCH_TERMINAL_SPECS.find(
    (t) => t.label.toLowerCase() === name || t.appNames.some((n) => n.toLowerCase() === name + '.app')
  )
  if (shell) return { role: 'terminal', hostName: shell.label, rank: 3 }
  return { role: 'other', rank: 4 }
}

// Match Swift's preference for a visible instance, then the active one.
// Preserve the winning native object and the original order within each tier.
export function sortDockApps(apps: readonly RunningAppInfo[], query = ''): RunningAppInfo[] {
  const unique = new Map<string, RunningAppInfo>()
  for (const app of apps) {
    const id = app.bundleId.toLowerCase()
    const previous = unique.get(id)
    if (
      !previous ||
      (app.hasVisibleWindow && !previous.hasVisibleWindow) ||
      (app.hasVisibleWindow === previous.hasVisibleWindow && app.isActive && !previous.isActive)
    ) {
      unique.set(id, app)
    }
  }

  const needle = query.trim().toLowerCase()
  return Array.from(unique.values(), (app) => ({ app, ...classifyDockTarget(app) }))
    .filter(({ app, hostName }) =>
      [app.name, app.bundleId, hostName].some((term) => term?.toLowerCase().includes(needle))
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ app }) => app)
}
