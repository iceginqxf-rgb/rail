import type { TaskRecord, WorkspaceRepo } from '../types';

export type CrossRepoLinkKind = 'pr' | 'issue';

export interface CrossRepoLinkRef {
  kind: CrossRepoLinkKind;
  owner: string;
  repo: string;
  /** `owner/repo`, or null when a URL carried no repository. */
  repoFull: string | null;
  number: number;
  url: string;
  key: string;
  /** Compact icon-paired label: `PR #12` or `Issue #34`. */
  shortLabel: string;
  /** Unambiguous reference: `owner/repo#12` when known. */
  fullLabel: string;
}

export interface RepoIdentity {
  owner: string;
  repo: string;
  full: string;
}

/** Accepts `owner/repo`, GitHub remote URLs and other common repository spellings. */
export function parseRepoIdentity(value: string | null | undefined): RepoIdentity | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const remote = /^(?:git@[^:]+:|https?:\/\/[^/]+\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  const raw = remote
    ? [remote[1], remote[2]]
    : trimmed.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean).slice(0, 2);
  if (raw.length < 2) return null;
  const owner = raw[0].replace(/\.git$/i, '');
  const repo = raw[1].replace(/\.git$/i, '');
  if (!owner || !repo || /[#?]/.test(owner) || /[#?]/.test(repo)) return null;
  return { owner, repo, full: `${owner}/${repo}` };
}

export interface ParsedPullRequestUrl {
  owner?: string;
  repo?: string;
  number: number;
  url: string;
}

export function parsePullRequestUrl(url: string | null | undefined): ParsedPullRequestUrl | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  const repoMatch = /^https?:\/\/[^/]+\/([^/\s]+)\/([^/\s]+)\/(?:pull|pulls)\/(\d+)/i.exec(trimmed);
  if (repoMatch) {
    return { owner: repoMatch[1], repo: repoMatch[2].replace(/\.git$/i, ''), number: Number(repoMatch[3]), url: trimmed };
  }
  const numberMatch = /\/pull\/(\d+)/i.exec(trimmed);
  if (numberMatch) return { number: Number(numberMatch[1]), url: trimmed };
  return null;
}

export function parseIssueUrl(url: string | null | undefined): { owner?: string; repo?: string; number: number; url: string } | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  const repoMatch = /^https?:\/\/[^/]+\/([^/\s]+)\/([^/\s]+)\/(?:issues|issue)\/(\d+)/i.exec(trimmed);
  if (repoMatch) {
    return { owner: repoMatch[1], repo: repoMatch[2].replace(/\.git$/i, ''), number: Number(repoMatch[3]), url: trimmed };
  }
  const numberMatch = /\/(?:issues|issue)\/(\d+)/i.exec(trimmed);
  if (numberMatch) return { number: Number(numberMatch[1]), url: trimmed };
  return null;
}

function makeRef(
  kind: CrossRepoLinkKind,
  identity: RepoIdentity | null,
  number: number,
  url: string
): CrossRepoLinkRef {
  const shortLabel = `${kind === 'pr' ? 'PR' : 'Issue'} #${number}`;
  const repoFull = identity?.full ?? null;
  return {
    kind,
    owner: identity?.owner ?? '',
    repo: identity?.repo ?? '',
    repoFull,
    number,
    url,
    key: `${kind}:${(repoFull ?? '').toLowerCase()}#${number}`,
    shortLabel,
    fullLabel: repoFull ? `${repoFull}#${number}` : shortLabel,
  };
}

function resolvePrRef(prUrl: string, explicitRepo: string | undefined): CrossRepoLinkRef | null {
  const parsedUrl = parsePullRequestUrl(prUrl);
  const identity = parseRepoIdentity(explicitRepo) ??
    (parsedUrl?.owner && parsedUrl.repo
      ? parseRepoIdentity(`${parsedUrl.owner}/${parsedUrl.repo}`)
      : null);
  if (!parsedUrl) {
    if (!identity) return null;
    const numberMatch = /#(\d+)\b/.exec(prUrl);
    if (!numberMatch) return null;
    return makeRef('pr', identity, Number(numberMatch[1]), prUrl);
  }
  return makeRef('pr', identity, parsedUrl.number, parsedUrl.url);
}

function resolveIssueRef(
  issue: { owner?: string; repo?: string; number?: number; url?: string },
  fallbackIdentity: RepoIdentity | null
): CrossRepoLinkRef | null {
  const parsedUrl = parseIssueUrl(issue.url);
  const explicit = issue.owner && issue.repo ? parseRepoIdentity(`${issue.owner}/${issue.repo}`) : null;
  const urlIdentity = parsedUrl?.owner && parsedUrl.repo
    ? parseRepoIdentity(`${parsedUrl.owner}/${parsedUrl.repo}`)
    : null;
  const identity = explicit ?? urlIdentity ?? fallbackIdentity;
  const number = typeof issue.number === 'number' && Number.isFinite(issue.number)
    ? issue.number
    : parsedUrl?.number;
  if (!number) return null;
  const url = issue.url || (identity ? `https://github.com/${identity.full}/issues/${number}` : '');
  return makeRef('issue', identity, number, url);
}

/** Linked PRs and Issues of one task, deduplicated by kind and reference. */
export function resolveTaskLinkRefs(task: TaskRecord): CrossRepoLinkRef[] {
  const refs: CrossRepoLinkRef[] = [];
  const seen = new Set<string>();
  const add = (ref: CrossRepoLinkRef | null) => {
    if (!ref || seen.has(ref.key)) return;
    seen.add(ref.key);
    refs.push(ref);
  };

  const fallbackIdentity = task.githubIssue
    ? parseRepoIdentity(`${task.githubIssue.owner}/${task.githubIssue.repo}`)
    : null;

  if (task.githubIssue) {
    add(resolveIssueRef(task.githubIssue, fallbackIdentity));
  }
  for (const link of task.links) {
    if ('issue' in link) {
      add(resolveIssueRef(link.issue, fallbackIdentity));
    } else if ('pr_url' in link) {
      add(resolvePrRef(link.pr_url, link.repo));
    }
  }
  return refs;
}

/** All linked PR/Issue references across tasks, deduplicated in task order. */
export function collectTaskLinkRefs(tasks: readonly TaskRecord[]): CrossRepoLinkRef[] {
  const refs: CrossRepoLinkRef[] = [];
  const seen = new Set<string>();
  for (const task of tasks) {
    for (const ref of resolveTaskLinkRefs(task)) {
      if (seen.has(ref.key)) continue;
      seen.add(ref.key);
      refs.push(ref);
    }
  }
  return refs;
}

export function resolvePullRequestRepo(pr: { repo?: string; url?: string }, loadedRepo?: string | null): string | null {
  const explicit = parseRepoIdentity(pr.repo);
  if (explicit) return explicit.full;
  const loaded = parseRepoIdentity(loadedRepo);
  const rawRepo = pr.repo?.trim();
  if (loaded && rawRepo && (rawRepo === loaded.repo || rawRepo === loaded.full)) return loaded.full;
  const parsedUrl = parsePullRequestUrl(pr.url);
  if (parsedUrl?.owner && parsedUrl.repo) return `${parsedUrl.owner}/${parsedUrl.repo}`;
  if (rawRepo) return rawRepo;
  return loaded?.full ?? null;
}

/**
 * Only show repository badges when the workspace has multiple repos or a link
 * points outside its single repository. Single-repo sidebars stay compact.
 */
export function isMultiRepoContext(
  workspaceRepos: ReadonlyArray<WorkspaceRepo> | undefined,
  refs: ReadonlyArray<{ repoFull?: string | null }>,
  extraRepos: ReadonlyArray<string | null | undefined> = []
): boolean {
  const repos = workspaceRepos ?? [];
  if (repos.length > 1) return true;

  const refFulls = new Set<string>();
  for (const ref of refs) {
    if (ref.repoFull) refFulls.add(ref.repoFull.toLowerCase());
  }
  if (refFulls.size > 1) return true;

  const extras = new Set<string>();
  for (const extra of extraRepos) {
    const identity = parseRepoIdentity(extra);
    if (identity) extras.add(identity.full.toLowerCase());
    else if (extra?.trim()) extras.add(extra.trim().toLowerCase());
  }
  if (extras.size > 1) return true;

  const workspaceNames = new Set<string>();
  let workspaceHasFull = false;
  for (const repo of repos) {
    if (repo.github) {
      workspaceNames.add(`${repo.github.owner}/${repo.github.repo}`.toLowerCase());
      workspaceHasFull = true;
    } else if (repo.name) {
      workspaceNames.add(repo.name.toLowerCase());
    }
  }

  const singleRef = refFulls.size === 1 ? [...refFulls][0] : null;
  const singleExtra = extras.size === 1 ? [...extras][0] : null;
  const target = singleRef ?? singleExtra;
  if (!target) return false;
  if (workspaceNames.size > 1) return true;
  if (workspaceNames.size === 1) {
    const onlyWorkspace = [...workspaceNames][0];
    if (workspaceHasFull || onlyWorkspace.includes('/')) {
      return onlyWorkspace !== target;
    }
    return onlyWorkspace !== target.split('/').pop();
  }
  // No workspace repo metadata: compare the references against each other.
  if (singleRef && singleExtra) return singleRef !== singleExtra;
  if (singleExtra && refFulls.size === 0) return false;
  return false;
}
