import { describe, expect, it } from 'vitest'
import { dockTargets } from '../src/shared/dock-targets'
import type { RunningAppInfo } from '../src/shared/types'

function app(name: string, bundleId: string): RunningAppInfo {
  return { name, bundleId, pid: 1, hasVisibleWindow: true, isActive: false, iconDataUrl: '' }
}

describe('dock targets', () => {
  it('pins the real Grok ID first, then name matches, without rewriting the native identity', () => {
    const active = { ...app('Editor', 'example.editor'), isActive: true }
    const exact = { ...app('Sand', 'com.anysphere.sand'), hasVisibleWindow: false }
    const fallback = app('MyGROK Preview', 'example.preview')
    const claude = app('Claude', 'com.anthropic.claudefordesktop')
    const apps = Object.freeze([active, claude, fallback, exact])
    expect(dockTargets(apps).map(({ app }) => app)).toEqual([exact, fallback, claude, active])
    expect(dockTargets(apps, ' GroK Bot ').map(({ app }) => app)).toEqual([exact, fallback])
    expect(dockTargets(apps, 'ANYSPHERE')[0].app).toBe(exact)
    expect(dockTargets(apps, 'preview')[0].app).toBe(fallback)
  })

  it.each([
    ['com.google.antigravity', 'Antigravity'],
    ['com.anthropic.claudefordesktop', 'Claude'],
    ['com.openai.codex', 'Codex'],
    ['com.openai.chat', 'ChatGPT'],
    ['com.todesktop.230313mzl4w4u92', 'Cursor']
  ])('supports bundle and name lookups for %s', (id, hostName) => {
    const byId = app('Desktop', id.toUpperCase())
    const byName = app(hostName.toLowerCase() + ' Preview', 'example.beta')
    expect(dockTargets([byId, byName], hostName).map((row) => row.hostName)).toEqual([
      hostName, hostName
    ])
  })

  it('keeps native order inside groups and searches by both display name and host alias', () => {
    const editor = app('Zed', 'example.zed')
    const terminal = app('Console', 'example.console')
    const chat = app('ChatGPT', 'com.openai.codex')
    const claude = app('Claude', 'example.claude')
    const apps = [editor, chat, terminal, claude]
    expect(dockTargets(apps).map(({ app }) => app)).toEqual([chat, claude, editor, terminal])
    expect(dockTargets(apps, 'Codex')[0].app).toBe(chat)
    expect(dockTargets(apps, 'chatgpt')[0].app).toBe(chat)
    expect(dockTargets(apps, 'missing')).toEqual([])
    expect(dockTargets([])).toEqual([])
  })
})
