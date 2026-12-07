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
      '请处理 GitHub 任务 #14（https://github.com/acme/demo/issues/14）：Add right-click copy menu\n' +
        '请先用 `gh issue view 14 -R acme/demo` 查看完整描述，按 rail-kanban 流程建分支开发、更新你的 <!-- rail:agent --> 徽章，完成后提 PR（关联 Closes #14）并将看板状态移至 In Review。'
    )
    expect(formatIssueAgentPrompt(sample, 'en-US')).toBe(
      'Please work on GitHub issue #14 (https://github.com/acme/demo/issues/14): Add right-click copy menu\n' +
        'Run `gh issue view 14 -R acme/demo` to read full details, follow the rail-kanban workflow (branch, update your <!-- rail:agent --> badge), then open a PR with `Closes #14` and move the board status to In Review.'
    )

    const noUrl = { url: '', repoNameWithOwner: '', number: 7, title: 'Pending sync issue' }
    expect(formatIssueAgentPrompt(noUrl, 'zh-CN')).toBe(
      '请处理任务 #7：Pending sync issue\n' +
        '请按 rail-kanban 流程建分支开发、更新你的 <!-- rail:agent --> 徽章，完成后提 PR（关联 Closes #7）并将看板状态移至 In Review。'
    )
    expect(formatIssueAgentPrompt(noUrl, 'en-US')).toBe(
      'Please work on issue #7: Pending sync issue\n' +
        'Follow the rail-kanban workflow (branch, update your <!-- rail:agent --> badge), then open a PR with `Closes #7` and move the board status to In Review.'
    )
  })
})
