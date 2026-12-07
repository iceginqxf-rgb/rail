import { describe, expect, it } from 'vitest'
import {
  formatIssueAgentPrompt,
  formatIssueIdTitle,
  formatIssueUrl
} from '../src/shared/issue-copy'

describe('issue-copy helpers', () => {
  it('resolves issue URL with fallback from repoNameWithOwner and number', () => {
    expect(
      formatIssueUrl({
        url: 'https://github.com/acme/demo/issues/42',
        repoNameWithOwner: 'acme/demo',
        number: 42
      })
    ).toBe('https://github.com/acme/demo/issues/42')

    expect(
      formatIssueUrl({
        url: '  ',
        repoNameWithOwner: 'acme/demo',
        number: 99
      })
    ).toBe('https://github.com/acme/demo/issues/99')

    expect(
      formatIssueUrl({
        url: '',
        repoNameWithOwner: '',
        number: 0
      })
    ).toBe('')
  })

  it('formats #ID and title cleanly', () => {
    expect(
      formatIssueIdTitle({
        number: 879,
        title: '  Fix auth callback redirect  '
      })
    ).toBe('#879 Fix auth callback redirect')
  })

  it('formats Agent handoff prompts in both zh-CN and en-US', () => {
    const sample = {
      url: 'https://github.com/acme/demo/issues/14',
      repoNameWithOwner: 'acme/demo',
      number: 14,
      title: 'Add right-click copy menu'
    }

    expect(formatIssueAgentPrompt(sample, 'zh-CN')).toBe(
      '请处理任务 #14（https://github.com/acme/demo/issues/14）：Add right-click copy menu'
    )
    expect(formatIssueAgentPrompt(sample, 'en-US')).toBe(
      'Please work on issue #14 (https://github.com/acme/demo/issues/14): Add right-click copy menu'
    )

    const noUrl = { url: '', repoNameWithOwner: '', number: 7, title: 'Pending sync issue' }
    expect(formatIssueAgentPrompt(noUrl, 'zh-CN')).toBe('请处理任务 #7：Pending sync issue')
    expect(formatIssueAgentPrompt(noUrl, 'en-US')).toBe(
      'Please work on issue #7: Pending sync issue'
    )
  })
})
