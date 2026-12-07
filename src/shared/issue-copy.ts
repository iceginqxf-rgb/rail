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
  const repo = issue.repoNameWithOwner.trim()

  if (lang === 'zh-CN') {
    if (url && repo) {
      return `请处理 GitHub 任务 #${issue.number}（${url}）：${title}\n请先用 \`gh issue view ${issue.number} -R ${repo}\` 查看完整描述，按 rail-kanban 流程建分支开发、更新你的 <!-- rail:agent --> 徽章，完成后提 PR（关联 Closes #${issue.number}）并将看板状态移至 In Review。`
    }
    if (url) {
      return `请处理 GitHub 任务 #${issue.number}（${url}）：${title}\n请按 rail-kanban 流程建分支开发、更新你的 <!-- rail:agent --> 徽章，完成后提 PR（关联 Closes #${issue.number}）并将看板状态移至 In Review。`
    }
    return `请处理任务 #${issue.number}：${title}\n请按 rail-kanban 流程建分支开发、更新你的 <!-- rail:agent --> 徽章，完成后提 PR（关联 Closes #${issue.number}）并将看板状态移至 In Review。`
  }

  if (url && repo) {
    return `Please work on GitHub issue #${issue.number} (${url}): ${title}\nRun \`gh issue view ${issue.number} -R ${repo}\` to read full details, follow the rail-kanban workflow (branch, update your <!-- rail:agent --> badge), then open a PR with \`Closes #${issue.number}\` and move the board status to In Review.`
  }
  if (url) {
    return `Please work on GitHub issue #${issue.number} (${url}): ${title}\nFollow the rail-kanban workflow (branch, update your <!-- rail:agent --> badge), then open a PR with \`Closes #${issue.number}\` and move the board status to In Review.`
  }
  return `Please work on issue #${issue.number}: ${title}\nFollow the rail-kanban workflow (branch, update your <!-- rail:agent --> badge), then open a PR with \`Closes #${issue.number}\` and move the board status to In Review.`
}
