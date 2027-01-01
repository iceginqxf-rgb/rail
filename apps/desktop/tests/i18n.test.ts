import { describe, expect, it } from 'vitest'
import { formatRecoveryTime, MESSAGES, resolveLanguage, translate } from '../src/renderer/src/i18n/core'

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{[a-zA-Z0-9_]+\}/g) ?? []
  return Array.from(new Set(matches)).sort()
}

describe('i18n messages & resolution', () => {
  it('resolves explicit and system locales cleanly', () => {
    expect(resolveLanguage('zh-CN', 'en-US')).toBe('zh-CN')
    expect(resolveLanguage('en-US', 'zh-CN')).toBe('en-US')
    expect(resolveLanguage('system', 'zh-CN')).toBe('zh-CN')
    expect(resolveLanguage('system', 'zh-Hant-TW')).toBe('zh-CN')
    expect(resolveLanguage('system', 'en-US')).toBe('en-US')
    expect(resolveLanguage('system', 'ja-JP')).toBe('en-US')
  })

  it('has non-empty zh and en strings with matching placeholders for every key', () => {
    const entries = Object.entries(MESSAGES)
    expect(entries.length).toBeGreaterThan(100)

    for (const [key, val] of entries) {
      expect(val.zh.trim().length, `${key} zh is empty`).toBeGreaterThan(0)
      expect(val.en.trim().length, `${key} en is empty`).toBeGreaterThan(0)
      expect(
        extractPlaceholders(val.zh),
        `${key} placeholder mismatch between zh and en`
      ).toEqual(extractPlaceholders(val.en))
    }
  })

  it('interpolates template variables in both locales', () => {
    expect(translate('zh-CN', 'time.minutesAgo', { n: 5 })).toBe('5 分钟前')
    expect(translate('en-US', 'time.minutesAgo', { n: 5 })).toBe('5m ago')
    expect(
      translate('en-US', 'drawer.mergeWithMethod', { method: 'Squash', number: 42 })
    ).toBe('Merge PR #42 using Squash')
  })

  it('does not promise deprecated rail-kanban skill sync in dispatch copy', () => {
    for (const lang of ['zh-CN', 'en-US'] as const) {
      expect(translate(lang, 'dispatch.installConfirmDesc', { terminal: 'Terminal' }))
        .not.toContain('rail-kanban')
      expect(translate(lang, 'dispatch.promptLabel')).not.toContain('rail-kanban')
    }
  })

  it('never shows a recovery time earlier than the real one', () => {
    const at = new Date(2026, 0, 5, 14, 31, 2).getTime()
    expect(formatRecoveryTime(at, 'zh-CN')).toBe('14:32')
    expect(formatRecoveryTime(new Date(2026, 0, 5, 14, 31, 0).getTime(), 'zh-CN')).toBe('14:31')
  })
})
