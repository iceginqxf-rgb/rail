import { describe, expect, it } from 'vitest'
import { classifyDockTarget, sortDockApps } from '../src/shared/dock-targets'
import type { RunningAppInfo } from '../src/shared/types'

function app(name: string, bundleId: string): RunningAppInfo {
  return { name, bundleId, pid: 1, hasVisibleWindow: true, isActive: false, iconDataUrl: '' }
}

describe('dock targets', () => {
  it('pins the real Grok ID first, then name matches, without rewriting native identities', () => {
    const active = { ...app('Editor', 'example.editor'), isActive: true }
    const exact = { ...app('Sand', 'com.anysphere.sand'), hasVisibleWindow: false }
    const fallback = app('MyGROK Preview', 'example.preview')
    const claude = app('Claude', 'com.anthropic.claudefordesktop')
    const apps = Object.freeze([active, claude, fallback, exact])
    expect(sortDockApps(apps)).toEqual([exact, fallback, claude, active])
    expect(sortDockApps(apps, ' GroK Bot ')).toEqual([exact, fallback])
    expect(sortDockApps(apps, 'ANYSPHERE')[0]).toBe(exact)
    expect(sortDockApps(apps, 'preview')[0]).toBe(fallback)
  })

  it.each([
    ['com.anysphere.sand', 'Grok Bot'],
    ['com.google.antigravity', 'Antigravity'],
    ['com.anthropic.claudefordesktop', 'Claude'],
    ['com.openai.codex', 'Codex'],
    ['com.openai.chat', 'ChatGPT'],
    ['com.todesktop.230313mzl4w4u92', 'Cursor']
  ])('recognizes AI hosts by bundle ID or name for %s', (id, hostName) => {
    const byId = app('Desktop', id.toUpperCase())
    const byName = app(hostName.toLowerCase() + ' Preview', 'example.beta')
    expect(classifyDockTarget(byId)).toMatchObject({ role: 'ai', hostName })
    expect(classifyDockTarget(byName)).toMatchObject({ role: 'ai', hostName })
  })

  it.each([
    ['dev.warp.Warp-Stable', 'Warp', 'warp'],
    ['com.mitchellh.ghostty', 'Ghostty', 'GHOSTTY'],
    ['com.googlecode.iterm2', 'iTerm2', 'iTerm.app'],
    ['com.apple.Terminal', 'Terminal', 'Terminal']
  ])('recommends %s after AI hosts and before ordinary apps', (id, hostName, alias) => {
    const byId = app('Shell', id.toUpperCase())
    const byName = app(alias, 'example.shell')
    const ai = app('Codex', 'com.openai.codex')
    const ordinary = app('Editor', 'example.editor')
    const apps = [ordinary, byId, byName, ai]
    expect(classifyDockTarget(byId)).toMatchObject({ role: 'terminal', hostName })
    expect(classifyDockTarget(byName)).toMatchObject({ role: 'terminal', hostName })
    expect(sortDockApps(apps)).toEqual([ai, byId, byName, ordinary])
    expect(sortDockApps(apps, hostName)).toEqual([byId, byName])
  })

  it('deduplicates repeated Grok entries by bundle ID, preferring visibility then focus', () => {
    const grok = app('Grok Bot', 'com.anysphere.sand')
    const hidden = { ...grok, hasVisibleWindow: false, isActive: true }
    const visible = { ...grok, pid: 2, bundleId: 'COM.ANYSPHERE.SAND' }
    const active = { ...grok, pid: 3, isActive: true }
    const preview = app('Grok Bot', 'example.preview')
    expect(sortDockApps([grok, grok])).toEqual([grok])
    expect(sortDockApps([hidden, visible])).toEqual([visible])
    expect(sortDockApps([visible, active, hidden, preview], 'grok')).toEqual([active, preview])
  })

  it('keeps native order inside groups and searches by display name and host alias', () => {
    const editor = app('Zed', 'example.zed')
    const consoleApp = app('Console', 'example.console')
    const chat = app('ChatGPT', 'com.openai.codex')
    const claude = app('Claude', 'example.claude')
    const apps = [editor, chat, consoleApp, claude]
    expect(classifyDockTarget(editor).role).toBe('other')
    expect(sortDockApps(apps)).toEqual([chat, claude, editor, consoleApp])
    expect(sortDockApps(apps, 'Codex')[0]).toBe(chat)
    expect(sortDockApps(apps, 'chatgpt')[0]).toBe(chat)
    expect(sortDockApps(apps, 'missing')).toEqual([])
    expect(sortDockApps([])).toEqual([])
  })
})
