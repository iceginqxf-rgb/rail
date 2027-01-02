import type { TaskRecord, WorkstreamSnapshot } from '../../../ui/types';

export interface EntityRef {
  kind: 'pr' | 'issue';
  owner?: string;
  repo?: string;
  number?: number;
  url?: string;
  label?: string;
}

const githubPattern = (segment: string) =>
  new RegExp(`github\\.com/([^/?#]+)/([^/?#]+)/${segment}/(\\d+)`, 'i');

const prUrlPattern = githubPattern('pull');
const prNumberPattern = /\/pull\/(\d+)/i;

function splitRepo(value?: string): { owner?: string; repo?: string } {
  const text = value?.trim();
  if (!text) return {};
  const slash = text.indexOf('/');
  if (slash < 0) return { repo: text };
  return { owner: text.slice(0, slash), repo: text.slice(slash + 1) };
}

function parsePrUrl(url: string, repoField?: string): EntityRef {
  const matched = prUrlPattern.exec(url);
  const field = splitRepo(repoField);
  const owner = matched?.[1] ?? field.owner;
  const repo = matched?.[2] ?? field.repo;
  const numberText = matched?.[3] ?? prNumberPattern.exec(url)?.[1];
  const number = numberText !== undefined ? Number(numberText) : undefined;
  return {
    kind: 'pr',
    ...(owner && { owner }),
    ...(repo && { repo }),
    ...(number !== undefined && Number.isFinite(number) && { number }),
    url,
  };
}

function issueRef(issue: { owner: string; repo: string; number: number; url?: string; label?: string }): EntityRef {
  return {
    kind: 'issue',
    owner: issue.owner,
    repo: issue.repo,
    number: issue.number,
    ...(issue.url && { url: issue.url }),
    ...(issue.label && { label: issue.label }),
  };
}

export function taskLinkRefs(task: TaskRecord): EntityRef[] {
  const refs: EntityRef[] = [];
  for (const link of task.links) {
    if ('pr_url' in link) refs.push(parsePrUrl(link.pr_url, link.repo));
    else if ('issue' in link) refs.push(issueRef(link.issue));
  }
  const github = task.githubIssue;
  if (github) {
    const duplicate = refs.some((ref) =>
      ref.kind === 'issue' &&
      ref.owner?.toLowerCase() === github.owner.toLowerCase() &&
      ref.repo?.toLowerCase() === github.repo.toLowerCase() &&
      ref.number === github.number);
    if (!duplicate) refs.push(issueRef(github));
  }
  return refs;
}

function dedupeKey(ref: EntityRef): string {
  const repo = `${ref.owner ?? ''}/${ref.repo ?? ''}`.toLowerCase();
  return `${ref.kind}:${repo}#${ref.number ?? ref.url ?? ''}`;
}

export function snapshotRefs(snapshot: WorkstreamSnapshot): EntityRef[] {
  const seen = new Set<string>();
  const out: EntityRef[] = [];
  for (const task of snapshot.tasks) {
    for (const ref of taskLinkRefs(task)) {
      const key = dedupeKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

/** One workspace is compact; several repositories, or links crossing repositories, show the repo. */
export function isMultiRepoSnapshot(snapshot: WorkstreamSnapshot): boolean {
  const repos = new Set<string>();
  for (const repo of snapshot.workspaceRepos ?? []) {
    if (repo.github?.owner && repo.github.repo) {
      repos.add(`${repo.github.owner}/${repo.github.repo}`.toLowerCase());
    }
  }
  for (const task of snapshot.tasks) {
    for (const ref of taskLinkRefs(task)) {
      if (ref.owner && ref.repo) repos.add(`${ref.owner}/${ref.repo}`.toLowerCase());
    }
  }
  return (snapshot.workspaceRepos?.length ?? 0) > 1 || repos.size > 1;
}

export function refUrl(ref: EntityRef): string | undefined {
  if (ref.url && /^https:\/\//i.test(ref.url)) return ref.url;
  if (ref.owner && ref.repo && ref.number !== undefined) {
    return `https://github.com/${ref.owner}/${ref.repo}/${ref.kind === 'pr' ? 'pull' : 'issues'}/${ref.number}`;
  }
  return ref.url;
}

export function refLabel(ref: EntityRef, multi: boolean): string {
  const number = ref.number !== undefined ? `#${ref.number}` : '';
  const kind = ref.kind === 'pr' ? 'PR' : 'Issue';
  let base: string;
  if (multi) {
    const repo = ref.owner && ref.repo ? `${ref.owner}/${ref.repo}` : ref.repo ?? ref.owner ?? '';
    base = repo ? `${repo}${number}` : `${kind} ${number}`.trim();
  } else {
    base = `${kind} ${number}`.trim();
  }
  const shown = base || ref.url || kind;
  return ref.label ? `${shown} · ${ref.label}` : shown;
}

export function refRepoKey(ref: EntityRef): string {
  return `${ref.owner?.toLowerCase() ?? ''}/${ref.repo?.toLowerCase() ?? ''}#${ref.number ?? ''}`;
}

export function prRowRef(pr: { repo: string; number: number }): string {
  return `${pr.repo.toLowerCase()}#${pr.number}`;
}

export function issueRefForDisplay(ref: EntityRef): EntityRef {
  // Keeps URLs usable on surfaces that only open https links.
  const url = refUrl(ref);
  return url ? { ...ref, url } : ref;
}
