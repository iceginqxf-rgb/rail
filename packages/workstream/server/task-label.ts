import type { GitHubIssueRef } from './types.js';

// Shared by the server and both sidebars, so keep it free of other imports.

type Issue = Pick<GitHubIssueRef, 'owner' | 'repo' | 'number'>;
interface Labeled { id: string; githubIssue?: Issue | null }
interface BoundRepo { enabled?: boolean; owner?: string; repo?: string }

const inBoundRepo = (issue: Issue, project: BoundRepo) =>
  issue.owner.toLowerCase() === project.owner?.toLowerCase() && issue.repo.toLowerCase() === project.repo?.toLowerCase();

/**
 * What people and agents call a task. On a GitHub board its number is that of its Issue, which is
 * the same for everybody and never changes. A board can hold Issues of other repositories, whose
 * numbers may coincide, so those are named in full.
 */
export function taskLabel(task: Labeled, project: BoundRepo): string {
  const issue = task.githubIssue;
  if (!issue || !project.enabled) return task.id;
  return inBoundRepo(issue, project) ? `TASK-${issue.number}` : `${issue.owner}/${issue.repo}#${issue.number}`;
}

/** The local ID, and so the folder, of the task of an Issue. */
export function issueTaskId(issue: Issue, project: BoundRepo): string {
  return inBoundRepo(issue, project) ? `TASK-${issue.number}`
    : `GH-${`${issue.owner}-${issue.repo}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48)}-${issue.number}`;
}

/** Labels by local ID, for what only names its task. */
export function taskLabels(tasks: readonly Labeled[], project: BoundRepo): (taskId: string) => string {
  const labels = new Map(tasks.map((task) => [task.id, taskLabel(task, project)]));
  return (taskId) => labels.get(taskId) ?? taskId;
}
