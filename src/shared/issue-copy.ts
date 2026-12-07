import type { RailIssue } from './types'

export function formatIssueUrl(
  issue: Pick<RailIssue, 'url' | 'repoNameWithOwner' | 'number'>
): string {
  const explicit = issue.url.trim()
  if (explicit) return explicit
  if (issue.repoNameWithOwner && issue.number > 0) {
    return `https://github.com/${issue.repoNameWithOwner}/issues/${issue.number}`
  }
  return ''
}

export function formatIssueIdTitle(issue: Pick<RailIssue, 'number' | 'title'>): string {
  return `#${issue.number} ${issue.title.trim()}`
}

export function formatIssueAgentPrompt(
  issue: Pick<RailIssue, 'url' | 'repoNameWithOwner' | 'number' | 'title'>,
  lang: 'zh-CN' | 'en-US'
): string {
  const url = formatIssueUrl(issue)
  const title = issue.title.trim()
  if (lang === 'zh-CN') {
    return url
      ? `请处理任务 #${issue.number}（${url}）：${title}`
      : `请处理任务 #${issue.number}：${title}`
  }
  return url
    ? `Please work on issue #${issue.number} (${url}): ${title}`
    : `Please work on issue #${issue.number}: ${title}`
}
