import { adoptIssueIds } from '../renumber.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseGitHubRemote, type SshHostResolver } from './remote-url.js';
import { legacyStatusPending, type WorkstreamStore } from '../storage.js';
import { listWorkspaceRepos } from '../workstreams.js';
import type {
  GitHubIssueRef,
  GitHubProjectConfig,
  StatusOption,
  PullRequestSummary,
  TaskLink,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from '../types.js';

const execFileAsync = promisify(execFile);

export { STATUS_TO_GITHUB, GITHUB_TO_STATUS } from '../task-status.js';
import { GITHUB_TO_STATUS, isStandardStatus, isTerminalStatus, projectStatus, statusIndex, type StatusCatalog } from '../task-status.js';

export type GitHubErrorCode = 'network' | 'auth' | 'not_found' | 'unknown';

export interface GitHubErrorClassification {
  code: GitHubErrorCode;
  message: string;
  detail: string;
}

const TRANSIENT_PATTERN =
  /EOF|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|network|timed?\s*out|temporarily unreachable|502|503|504|bad gateway|service unavailable|gateway timeout|connection reset|connection refused/i;
const AUTH_PATTERN =
  /HTTP 40[13]|401|403|authentication|bad credentials|unauthorized|forbidden|insufficient scope|resource not accessible|scope required|gh auth|not logged in|token/i;
const NOT_FOUND_PATTERN =
  /HTTP 404|404|not found|could not resolve|does not exist|no such|NOT_FOUND/i;

function rawErrorText(raw: unknown): string {
  if (raw instanceof Error) {
    const e = raw as Error & { stderr?: string | Buffer; stdout?: string | Buffer };
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.stderr ? e.stderr.toString('utf8') : '';
    const stdout = typeof e.stdout === 'string' ? e.stdout : e.stdout ? e.stdout.toString('utf8') : '';
    const message = e.message || '';
    // Prefer stderr (where gh writes errors); fall back to stdout + message.
    const parts = [stderr.trim(), stdout.trim(), message.trim()].filter(Boolean);
    return parts.join('\n');
  }
  if (raw && typeof raw === 'object') {
    const o = raw as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const parts: string[] = [];
    for (const v of [o.stderr, o.stdout, o.message]) {
      if (typeof v === 'string' && v.trim()) parts.push(v.trim());
      else if (v != null) parts.push(String(v));
    }
    if (parts.length) return parts.join('\n');
  }
  return String(raw ?? '');
}

function isTransientError(raw: unknown): boolean {
  const text = rawErrorText(raw);
  return TRANSIENT_PATTERN.test(text);
}

// 404/405/409/422 are GitHub's definitive answers (missing, not mergeable, head
// moved, invalid); retrying them over REST cannot change the outcome.
function shouldFallbackToRestMerge(raw: unknown): boolean {
  // Drop execFile's "Command failed: gh ..." line so argv cannot match.
  const text = rawErrorText(raw).replace(/^Command failed:.*$/gm, '');
  if (/HTTP (404|405|409|422)\b/i.test(text)) return false;
  // execFile timeouts carry no error text, only `killed`.
  if ((raw as { killed?: boolean } | null)?.killed) return true;
  return TRANSIENT_PATTERN.test(text) || /\bTLS\b|graphql/i.test(text);
}

/**
 * Map a raw `gh` failure (execFile error, stderr text, or thrown value) into a
 * clean, user-facing classification. Never throws.
 */
export function classifyGitHubError(raw: unknown): GitHubErrorClassification {
  const detail = rawErrorText(raw).trim().slice(0, 2000) || String(raw ?? 'unknown error');

  if (TRANSIENT_PATTERN.test(detail) && !AUTH_PATTERN.test(detail) && !NOT_FOUND_PATTERN.test(detail)) {
    return {
      code: 'network',
      message: 'GitHub temporarily unreachable — will retry automatically',
      detail,
    };
  }
  if (AUTH_PATTERN.test(detail)) {
    return {
      code: 'auth',
      message: 'GitHub authentication or project scope required',
      detail,
    };
  }
  if (NOT_FOUND_PATTERN.test(detail)) {
    return {
      code: 'not_found',
      message: 'GitHub project or repository not found',
      detail,
    };
  }
  return {
    code: 'unknown',
    message: 'GitHub sync failed',
    detail,
  };
}

export { parseGitHubRemote };

/** A GitHub Projects v2 item fetched from the remote board. */
export interface RemoteProjectItem {
  /** ProjectV2Item node ID (PVTI_...). */
  itemId: string;
  /** Issue node ID (I_...) when the item is backed by an Issue. */
  issueNodeId?: string;
  /** Issue number on GitHub. */
  number?: number;
  title: string;
  body?: string;
  url?: string;
  state?: string;
  stateReason?: string;
  /** owner/repo of the backing issue repository. */
  repo?: string;
  /** Raw Status field option name, e.g. 'In Progress'. */
  statusName?: string;
  statusOptionId?: string | null;
  /** Raw Priority field option name, e.g. 'High'. */
  priorityName?: string;
}

export interface RemoteProjectItemPatch {
  githubAutoDone?: TaskRecord['githubAutoDone'];
  preserveUpdatedAt?: boolean;
  githubStatusPending?: boolean;
  title?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  githubIssue?: GitHubIssueRef;
}

export interface ReconcileResult {
  updates: Array<{ taskId: string; patch: RemoteProjectItemPatch }>;
  creates: Array<{
    githubAutoDone?: 'issue';
    id?: string;
    title: string;
    notes: string;
    status: TaskStatus;
    priority?: TaskPriority;
    githubIssue: GitHubIssueRef;
  }>;
}

const STATUS_FIELD = `id statusField: field(name: "Status") {
  ... on ProjectV2SingleSelectField { id name options { id name } }
}`;

const STATUS_VALUE = `statusValue: fieldValueByName(name: "Status") {
  ... on ProjectV2ItemFieldSingleSelectValue { optionId name }
}`;

function readCatalog(project: GraphProject) {
  const field = project.statusField;
  if (!project.id || !field?.id || !Array.isArray(field.options) ||
      field.options.some(o => !o?.id || typeof o.name !== 'string') ||
      new Set(field.options.map(o => o.id)).size !== field.options.length) {
    throw new Error('Missing or incomplete GitHub Status field');
  }
  return {
    statusFieldId: field.id,
    statusColumns: field.options,
    statusOptions: Object.fromEntries(field.options.map(o => [o.name, o.id])),
  };
}

type Board = StatusCatalog & { owner?: string; repo?: string };

class UnresolvedStatus extends Error {}
class MissingProjectItem extends Error {}

function needsLegacyStatusCheck(task: TaskRecord): boolean {
  return task.githubStatusPending === undefined || task.githubStatusInferred === true;
}

function canAutoComplete(status?: TaskStatus) {
  return status === 'in_progress' || status === 'in_review';
}

function hasPendingWrite(task: TaskRecord, item: RemoteProjectItem): boolean {
  // An automatic restore is weaker than a real selection made on the board
  // while the item-add response was in flight.
  return task.githubStatusPending === true && !task.githubAutoDone && (!task.githubStatusRestore || item.statusOptionId === null);
}

function statusResolver(board: Board = {}) {
  const index = statusIndex(board);

  // A key is only the current representation of a particular option. A missing
  // pinned ID must stay unresolved even if its old name has been reused.
  function target(task: TaskRecord, optionId = task.githubStatusOptionId): TaskStatus | undefined {
    if (!optionId) return task.status;
    if (!isStandardStatus(task.status) &&
        (!board.projectId || task.status !== projectStatus(board.projectId, optionId))) return undefined;
    return index.byId.get(optionId);
  }

  function read(item: Pick<RemoteProjectItem, 'itemId' | 'statusOptionId' | 'statusName'>): TaskStatus {
    if (item.statusOptionId === null && board.projectId) return projectStatus(board.projectId);
    const status = item.statusOptionId !== undefined
      ? index.byId.get(item.statusOptionId ?? '')
      : item.statusName && (board.statusColumns || board.statusOptions
        ? index.byName.get(item.statusName) : GITHUB_TO_STATUS.get(item.statusName.trim().toLowerCase()));
    if (!status) throw new UnresolvedStatus(`Unresolved GitHub Status for item ${item.itemId}`);
    return status;
  }

  return { read, target, byKey: index.byKey };
}

export function buildPullProjectItemsQuery(rootType: 'user' | 'organization'): string {
  return `
    query($owner: String!, $number: Int!, $cursor: String) {
      ${rootType}(login: $owner) {
        projectV2(number: $number) {
          ${STATUS_FIELD}
          items(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              ${STATUS_VALUE}
              fieldValues(first: 20) {
                nodes {
                  ... on ProjectV2ItemFieldSingleSelectValue {
                    name
                    field { ... on ProjectV2SingleSelectField { name } }
                  }
                }
              }
              content {
                __typename
                ... on Issue {
                  id number title body url state stateReason
                  repository { nameWithOwner }
                }
                ... on PullRequest {
                  id number title body url state
                  repository { nameWithOwner }
                }
                ... on DraftIssue { id title body }
              }
            }
          }
        }
      }
    }
  `;
}

type StatusOptionValue = { optionId?: string | null; name?: string };

function readStatusValue(value: StatusOptionValue | null) {
  return value === null
    ? { statusOptionId: null }
    : { statusOptionId: value.optionId ?? undefined, statusName: value.name };
}

export function parseRemoteProjectNodes(nodes: Array<Record<string, unknown>>): RemoteProjectItem[] {
  const items: RemoteProjectItem[] = [];
  for (const node of nodes) {
    const content = node?.content as Record<string, unknown> | null | undefined;
    if (!content || typeof content !== 'object') continue;
    const typename = (content.__typename as string) || '';
    const isIssue = typename === 'Issue';
    const isPr = typename === 'PullRequest';
    const isDraft = typename === 'DraftIssue';
    if (!isIssue && !isPr && !isDraft) continue;

    let statusName: string | undefined;
    let priorityName: string | undefined;
    const fv = node.fieldValues as { nodes?: Array<Record<string, unknown>> } | undefined;
    for (const fvn of fv?.nodes || []) {
      const fieldObj = fvn.field as { name?: string } | undefined;
      const fname = fieldObj?.name?.toLowerCase();
      const valName = fvn.name as string | undefined;
      if (!valName) continue;
      if (fname === 'status') statusName = valName;
      else if (fname === 'priority') priorityName = valName;
    }

    items.push({
      itemId: String(node.id || ''),
      issueNodeId: isIssue || isPr ? String(content.id || '') : undefined,
      number: typeof content.number === 'number' ? content.number : undefined,
      title: String(content.title || ''),
      body: typeof content.body === 'string' ? content.body : undefined,
      url: typeof content.url === 'string' ? content.url : undefined,
      ...(isIssue && typeof content.stateReason === 'string' ? { stateReason: content.stateReason } : {}),
      state: typeof content.state === 'string' ? content.state : undefined,
      repo: (content.repository as { nameWithOwner?: string } | undefined)?.nameWithOwner,
      ...('statusValue' in node ? readStatusValue(node.statusValue as StatusOptionValue | null) : { statusName }),
      priorityName,
    });
  }
  return items;
}

/**
 * True only for GitHub's GraphQL "no such root object" answer. `classifyGitHubError`
 * is too broad here: it also reports DNS failures ("no such host") as `not_found`.
 */
function isGraphQLNotFound(raw: unknown): boolean {
  return /Could not resolve to (?:a User|an Organization|a ProjectV2)\b/i.test(rawErrorText(raw));
}

export interface ListedProject {
  number: number;
  title: string;
  url: string;
  closed: boolean;
}

/**
 * Parse `gh project list --format json` output. Recent gh releases emit an object
 * shaped `{ projects: [...], totalCount }`, older ones a bare array, so accept both.
 * Closed projects are dropped entirely. Returns `[]` on unparseable input.
 */
export function parseProjectListJson(raw: string): ListedProject[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return parseProjectNodes(parsed);
}

function parseProjectNodes(parsed: unknown): ListedProject[] {
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { projects?: unknown[] }).projects)
      ? ((parsed as { projects: unknown[] }).projects as unknown[])
      : [];
  const out: ListedProject[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = item as { number?: unknown; title?: unknown; url?: unknown; closed?: unknown };
    if (typeof p.number !== 'number' || typeof p.title !== 'string' || !p.title) continue;
    if (p.closed === true) continue;
    out.push({
      number: p.number,
      title: p.title,
      url: typeof p.url === 'string' && p.url ? p.url : '',
      closed: false,
    });
  }
  return out;
}

const TASK_PREFIX_RE = /^\[(TASK-\d+)\]\s*/;

export function stripTaskPrefix(title: string): string {
  return title.replace(TASK_PREFIX_RE, '').trim();
}

/** The local ID a task had when its Issue was opened: in the body, and in older Issues in the title. */
function draftIdOf({ title, body }: { title: string; body?: string }): string | undefined {
  return /<!-- harness-workstream:task ([\w-]+) -->/.exec(body ?? '')?.[1] ?? TASK_PREFIX_RE.exec(title)?.[1];
}

function sameRepo(a: { owner: string; repo: string }, b: { owner: string; repo: string }): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export interface RemoteBranchResult {
  status: 'removed' | 'skipped';
  reason?: string;
}

// https://docs.github.com/en/graphql/reference/git#updaterefs
// beforeOid is checked by GitHub in the same transaction as the zero-OID deletion.
const DELETE_MERGED_REF = `mutation($repo: ID!, $ref: GitRefname!, $sha: GitObjectID!) {
  updateRefs(input: {repositoryId: $repo, refUpdates: [{
    name: $ref, beforeOid: $sha, afterOid: "0000000000000000000000000000000000000000"
  }]}) { clientMutationId }
}`;

/** Normalize a GitHub PR/Issue URL to its canonical `https://github.com/{owner}/{repo}/{pull|issues}/{number}` form. */
export function normalizeGitHubIssueOrPrUrl(url: string): string | null {
  const m = /github\.com\/([^/\s]+)\/([^/\s]+)\/(pull|issues)\/(\d+)/i.exec(url.trim());
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  const kind = m[3].toLowerCase() === 'pull' ? 'pull' : 'issues';
  const num = m[4].replace(/^0+(?=\d)/, '');
  return `https://github.com/${owner}/${repo}/${kind}/${num}`;
}

/** Extract the repo-local `#N` issue/PR number from a GitHub issue or pull URL. */
export function githubIssueNumberFromUrl(url: string): number | null {
  const m = /github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull)\/(\d+)/i.exec(url.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Find the local task linked to a merged pull request. Matching precedence:
 *  1. `pr_url` / `url` task link whose normalized URL equals the PR URL.
 *  2. `githubIssue` ref whose `owner/repo#number` matches the PR.
 *  3. `url` / `pr_url` link containing `#N` or `/pull/N` for the same repo.
 *  4. Task `notes` / `links` text mentioning `#N` or `Closes #N` / `Refs #N` / `Fixes #N`.
 */
export function findTaskForPullRequest(
  tasks: TaskRecord[],
  pr: { url: string; number: number; repo?: string }
): TaskRecord | null {
  const canonical = normalizeGitHubIssueOrPrUrl(pr.url);
  const prNumber = pr.number;
  const repoRef = pr.repo ? pr.repo.toLowerCase() : null;

  const linkUrl = (l: TaskLink): string | null => {
    if ('pr_url' in l) return l.pr_url;
    if ('url' in l) return l.url.url;
    return null;
  };

  // Pass 1: exact normalized URL match on pr_url / url links.
  for (const t of tasks) {
    for (const l of t.links || []) {
      const u = linkUrl(l);
      if (u && canonical && normalizeGitHubIssueOrPrUrl(u) === canonical) return t;
    }
  }

  // Pass 2: githubIssue ref matches owner/repo + number.
  if (repoRef) {
    const [owner, repo] = repoRef.split('/');
    for (const t of tasks) {
      const gi = t.githubIssue;
      if (!gi) continue;
      if (
        gi.number === prNumber &&
        gi.owner.toLowerCase() === owner?.toLowerCase() &&
        gi.repo.toLowerCase() === repo?.toLowerCase()
      ) {
        return t;
      }
    }
  }

  // Pass 3: any link URL whose extracted number equals prNumber and (when repo known) same repo.
  for (const t of tasks) {
    for (const l of t.links || []) {
      const u = linkUrl(l);
      if (!u) continue;
      const num = githubIssueNumberFromUrl(u);
      if (num !== prNumber) continue;
      if (repoRef) {
        const m = /github\.com\/([^/\s]+)\/([^/\s]+)/i.exec(u);
        if (m) {
          const linkRepo = `${m[1]}/${m[2].replace(/\.git$/i, '')}`.toLowerCase();
          if (linkRepo !== repoRef) continue;
        }
      }
      return t;
    }
  }

  // Pass 4: notes / link labels mentioning closing keywords + #N.
  const mentionRe = new RegExp(`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|ref(?:s|erence[sd])?)\\s+#${prNumber}\\b`, 'i');
  for (const t of tasks) {
    if (mentionRe.test(t.notes || '')) return t;
    for (const l of t.links || []) {
      const label = 'document' in l ? l.document.label : 'url' in l ? l.url.label : undefined;
      if (label && mentionRe.test(label)) return t;
    }
  }

  return null;
}

interface ClosingIssues {
  body?: string;
  closingIssuesReferences?: Array<{ url?: string; number?: number; repository?: { name: string; owner: { login: string } } }>;
}

function linkedPrTasks(tasks: TaskRecord[], repo: string, number: number, view: ClosingIssues) {
  const url = `https://github.com/${repo}/pull/${number}`.toLowerCase();
  const issues = new Set<string>();
  for (const { url, number, repository } of view.closingIssuesReferences ?? []) {
    if (url) issues.add(url.toLowerCase());
    else if (number && repository?.owner?.login && repository.name) {
      issues.add(`https://github.com/${repository.owner.login}/${repository.name}/issues/${number}`.toLowerCase());
    }
  }
  // GitHub 可能只返回连续编号中的第一项。只补充本仓的关闭指令，排除引用、示例和注释。
  const body = (view.body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  let fence = '';
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const list = /^ {0,3}(?:[-*+]\s+)?(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(#\d+\b(?:\s*[,，]\s*#\d+\b)*)/i.exec(line);
    for (const id of list?.[1]?.match(/\d+/g) ?? []) {
      issues.add(`https://github.com/${repo}/issues/${id}`.toLowerCase());
    }
  }

  const linked = tasks.filter(task => {
    const ref = task.githubIssue;
    if (ref) {
      const base = `https://github.com/${ref.owner}/${ref.repo}`.toLowerCase();
      if (issues.has(`${base}/issues/${ref.number}`) || `${base}/pull/${ref.number}` === url) return true;
    }
    return task.links.some(link => {
      const target = 'pr_url' in link ? link.pr_url : 'url' in link ? link.url.url : '';
      return normalizeGitHubIssueOrPrUrl(target)?.toLowerCase() === url;
    });
  });
  // 兼容只有备注的旧记录，弱匹配不能扩大已有明确关联的范围。
  if (linked.length) return linked;
  const fallback = findTaskForPullRequest(tasks, { url, number, repo });
  return fallback ? [fallback] : [];
}

export function projectPriority(name?: string): TaskPriority | undefined {
  switch (name) {
    case 'P0': case 'Urgent': return 'Urgent';
    case 'P1': case 'High': return 'High';
    case 'P2': case 'Medium': return 'Medium';
    case 'P3': case 'Low': return 'Low';
  }
}

/**
 * Pure reconciliation between local task records and remote GitHub Projects v2 items.
 *
 * Matching precedence for a remote item:
 *  1. Project item ID, then the actual repository and Issue number.
 *  2. A [TASK-N] prefix and matching title within the bound repository.
 *
 * Resolve both import and update through the same option ID index.
 */
export function reconcileRemoteProjectItems(
  localTasks: TaskRecord[],
  remoteItems: RemoteProjectItem[],
  context?: Board
): ReconcileResult {
  const result: ReconcileResult = { updates: [], creates: [] };
  const statuses = statusResolver(context);
  const byItem = new Map<string, TaskRecord>();
  const byIssueNumber = new Map<string, TaskRecord>();
  const byTaskId = new Map<string, TaskRecord>();
  for (const t of localTasks) {
    byTaskId.set(t.id.toUpperCase(), t);
    const gi = t.githubIssue;
    if (gi?.projectItemId) byItem.set(gi.projectItemId, t);
    if (gi) byIssueNumber.set(`${gi.owner}/${gi.repo}#${gi.number}`.toLowerCase(), t);
  }

  const boundRepo = context?.owner && context.repo
    ? `${context.owner}/${context.repo}`.toLowerCase() : undefined;
  const claimed = new Set<string>();
  const seen = new Set<string>();
  for (const item of remoteItems) {
    if (!item.number || !item.repo) continue;
    const repoName = item.repo;
    const issueKey = `${repoName.toLowerCase()}#${item.number}`;
    if (seen.has(issueKey)) continue;
    seen.add(issueKey);
    const [owner, repo] = repoName.split('/');
    const mappedStatus = statuses.read(item);
    const priority = projectPriority(item.priorityName);
    // 只纠正仍在标准进行中或待审核列的 Issue。关闭未合并的 PR 不代表交付完成。
    const closed = item.state === 'CLOSED' && item.stateReason !== 'NOT_PLANNED' &&
      item.url?.endsWith(`/issues/${item.number}`) && statuses.byKey.get('done')?.writable;
    const staleColumn = closed && canAutoComplete(mappedStatus);
    const cleanTitle = stripTaskPrefix(item.title);
    const tid = repoName.toLowerCase() === boundRepo ? draftIdOf(item) : undefined;
    const linked = byItem.get(item.itemId) ?? byIssueNumber.get(issueKey);
    const candidate = tid ? byTaskId.get(tid.toUpperCase()) : undefined;
    // Local numbers can be reused in a different workspace on the same repo.
    const matched = linked ?? (candidate?.title.trim() === cleanTitle && item.url ? candidate : undefined);
    // A duplicate [TASK-N] must never retarget an existing link.
    if (matched && (claimed.has(matched.id) || (!linked && matched.githubIssue))) continue;
    if (!matched) {
      if (!owner || !repo || !item.url) continue;
      result.creates.push({
        title: cleanTitle, notes: item.body || '', status: mappedStatus,
        ...(staleColumn ? { githubAutoDone: 'issue' as const } : {}),
        priority,
        githubIssue: { owner, repo, number: item.number, url: item.url, nodeId: item.issueNodeId,
          projectItemId: item.itemId, lastSyncedAt: new Date().toISOString() },
      });
      continue;
    }
    claimed.add(matched.id);

    const patch: RemoteProjectItemPatch = {};
    if (cleanTitle && cleanTitle !== matched.title) patch.title = cleanTitle;
    // A title match recovers the link, but cannot authorize overwriting an
    // existing card with a newly created task's default status.
    const pending = !!linked && (needsLegacyStatusCheck(matched)
      ? legacyStatusPending(matched, mappedStatus) : hasPendingWrite(matched, item));
    const target = statuses.target(matched);
    // 远端已是 Done 时也要消除旧的进行中写入，防止下次同步把卡片移回去。
    const merged = matched.githubAutoDone === 'merge' && statuses.byKey.get('done')?.writable;
    const autoDone = (staleColumn || (merged && canAutoComplete(mappedStatus))) &&
      (!pending || canAutoComplete(target));
    const acceptDone = closed && mappedStatus === 'done' && canAutoComplete(target);
    const nextStatus = pending && !autoDone && !acceptDone ? target : mappedStatus;
    const unpushedStatus = autoDone || nextStatus !== mappedStatus;
    if (autoDone && !matched.githubAutoDone) patch.githubAutoDone = 'issue';
    if (nextStatus !== undefined && nextStatus !== matched.status) patch.status = nextStatus;
    const refreshedOption = !pending && item.statusOptionId && item.statusOptionId !== matched.githubStatusOptionId;
    if (patch.githubAutoDone || patch.status !== undefined || matched.githubStatusInferred || matched.githubStatusPending !== unpushedStatus || refreshedOption) {
      patch.githubStatusPending = unpushedStatus;
    }

    if (priority && priority !== matched.priority) patch.priority = priority;

    if (!matched.githubIssue && owner && repo && item.url) {
      patch.githubIssue = {
        owner,
        repo,
        number: item.number,
        url: item.url,
        nodeId: item.issueNodeId,
        projectItemId: item.itemId,
        lastSyncedAt: new Date().toISOString(),
      };
    } else if (matched.githubIssue) {
      // Refresh node/item ids if they changed remotely, keep local links intact.
      const gi = matched.githubIssue;
      const nextGi: GitHubIssueRef = { ...gi };
      let changed = false;
      if (owner && repo && (gi.owner !== owner || gi.repo !== repo || gi.number !== item.number)) {
        Object.assign(nextGi, { owner, repo, number: item.number });
        changed = true;
      }
      if (item.issueNodeId && item.issueNodeId !== gi.nodeId) {
        nextGi.nodeId = item.issueNodeId;
        changed = true;
      }
      if (item.itemId && item.itemId !== gi.projectItemId) {
        nextGi.projectItemId = item.itemId;
        changed = true;
      }
      if (item.url && item.url !== gi.url) {
        nextGi.url = item.url;
        changed = true;
      }
      if (changed) {
        if (!unpushedStatus) nextGi.lastSyncedAt = new Date().toISOString();
        patch.githubIssue = nextGi;
      }
    }

    if (Object.keys(patch).length > 0) {
      // A rename can change the key without moving the card.
      if (!patch.title && !patch.priority && (!patch.status || patch.status === target)) {
        patch.preserveUpdatedAt = true;
      }
      result.updates.push({ taskId: matched.id, patch });
    }
  }

  return result;
}

/**
 * Match only the actual issue repository. Reconciliation already repairs IDs
 * and timestamps, neither of which is evidence of a local status change.
 */
export function selectTasksNeedingPush(
  localTasks: TaskRecord[],
  remoteItems: RemoteProjectItem[],
  context?: Board
): TaskRecord[] {
  const statuses = statusResolver(context);
  const remoteByItem = new Map(remoteItems.map(item => [item.itemId, item]));
  const remoteByIssue = new Map<string, RemoteProjectItem>();
  for (const item of remoteItems) {
    if (!item.number || !item.repo) continue;
    const [o, r] = item.repo.split('/');
    if (!o || !r) continue;
    remoteByIssue.set(`${o.toLowerCase()}/${r.toLowerCase()}#${item.number}`, item);
  }

  const needing: TaskRecord[] = [];
  for (const task of localTasks) {
    const gi = task.githubIssue;
    if (!gi || !gi.number) {
      // No link yet — needs create + link.
      needing.push(task);
      continue;
    }

    const remote = remoteByItem.get(gi.projectItemId ?? '') ?? remoteByIssue.get(`${gi.owner}/${gi.repo}#${gi.number}`.toLowerCase());
    if (task.githubAutoDone) {
      if (remote && canAutoComplete(statuses.read(remote))) needing.push(task);
      continue;
    }
    if (!remote) {
      needing.push(task);
      continue;
    }
    if (hasPendingWrite(task, remote) && statuses.read(remote) !== statuses.target(task)) {
      needing.push(task);
    }
  }
  return needing;
}

export type GitHubAuthentication = (queryOwner?: string) => { login: string; token?: string | null; path?: string };

// A preference follows the board, including legacy bindings that only stored its owner and number.
export function projectAutoSync(
  previous: GitHubProjectConfig | undefined, id: string, owner: string | undefined, number: number
): boolean {
  if (!previous) return true;
  const priorOwner = previous.projectOwner || (previous.enabled || !previous.repo ? previous.owner : undefined);
  const same = previous.projectId ? previous.projectId === id :
    previous.projectNumber === number && owner && priorOwner?.toLowerCase() === owner.toLowerCase();
  return same ? previous.autoSyncOnTaskUpdate ?? true : true;
}

export class GitHubProjectSync {
  private syncInFlight: Promise<{
    synced: number;
    pulledCreated: number;
    pulledUpdated: number;
    pushed: number;
    errors: Array<{ taskId: string; error: string }>;
  }> | null = null;
  // Serialize full pulls and immediate pushes so stale completions cannot
  // overtake a newer drop or race the creation of an Issue.
  private syncQueue = Promise.resolve();

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.syncQueue.then(work);
    this.syncQueue = result.then(() => {}, () => {});
    return result;
  }

  constructor(private readonly store: WorkstreamStore, private readonly authenticate?: GitHubAuthentication) {}

  /** True while a sync run is in flight. */
  isSyncing(): boolean {
    return this.syncInFlight !== null;
  }

  /** True when Issues and Projects v2 may be touched at all. Native mode never syncs. */
  private isProjectSource(): boolean {
    return this.store.getTaskSource() === 'github_project';
  }

  /** Patches only the given fields, so a slow call cannot restore a binding that was removed meanwhile. */
  private saveSyncStatus(
    status: Partial<Pick<GitHubProjectConfig, 'lastSyncedAt' | 'lastError' | 'lastErrorCode' | 'lastErrorDetail'>>
  ): void {
    const current = this.store.getState().githubProject;
    this.store.saveState({ githubProject: { ...current, ...status } });
  }

  private async resolveScopedToken(env: NodeJS.ProcessEnv, owner?: string, login?: string): Promise<string | null> {
    // A desktop account is explicit. A failed lookup must never fall through to another gh login.
    const argsList = login !== undefined ? [['auth', 'token', '-u', login]]
      : owner ? [['auth', 'token', '-u', owner], ['auth', 'token']] : [['auth', 'token']];
    for (const args of argsList) {
      try {
        const { stdout } = await execFileAsync('gh', args, { env, timeout: 10000 });
        const token = stdout.trim();
        if (token) return token;
      } catch {
        // Try next fallback
      }
    }
    return null;
  }

  private async runGhOnce(args: string[], owner?: string): Promise<string> {
    const account = this.authenticate?.(owner);
    const env: NodeJS.ProcessEnv = { ...process.env, RAIL_GH_SHIM_BYPASS: '1' };
    if (account?.path) env.PATH = account.path;
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    const token = account?.token || await this.resolveScopedToken(env, owner, account?.login);
    if (!token) throw new Error('GitHub authentication failed. Run gh auth login and retry.');
    env.GH_TOKEN = token;
    const { stdout } = await execFileAsync('gh', args, {
      env,
      cwd: this.store.workspaceRoot,
      timeout: 20000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }

  /**
   * Run a `gh` command with per-command scoped `GH_TOKEN` (never `gh auth
   * switch`). Retries transient failures (EOF, timeouts, 5xx, ECONNRESET,
   * ETIMEDOUT, network errors) up to 2 times with exponential backoff.
   */
  private runGh(args: string[], owner?: string, { retry = true } = {}): Promise<string> {
    const run = () => this.runGhOnce(args, owner);
    return retry ? this.withGhRetries(run) : run();
  }

  private async withGhRetries<T>(operation: () => Promise<T>): Promise<T> {
    const maxAttempts = 3; // initial + 2 retries
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await operation();
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts - 1 && isTransientError(err)) {
          const delayMs = 250 * Math.pow(2, attempt); // 250ms, 500ms
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  private async rootGitHubRepo(resolveSshHost?: SshHostResolver): Promise<{ owner: string; repo: string } | null> {
    if (!fs.existsSync(path.join(this.store.workspaceRoot, '.git'))) return null;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', this.store.workspaceRoot, 'remote', 'get-url', 'origin'],
        { timeout: 5000 }
      );
      return parseGitHubRemote(stdout, resolveSshHost);
    } catch {
      return null;
    }
  }

  private workspaceGitHubRepo(expectedRepo?: string): { owner: string; repo: string } | null {
    const repos = listWorkspaceRepos(this.store.workspaceRoot)
      .filter((repo) => repo.github)
      .map((repo) => ({ owner: repo.github!.owner, repo: repo.github!.repo }));
    const expected = expectedRepo?.trim().toLowerCase();
    if (expected) {
      const matches = repos.filter((repo) => `${repo.owner}/${repo.repo}`.toLowerCase() === expected);
      return matches.length === 1 ? matches[0] : null;
    }
    return repos.length === 1 ? repos[0] : null;
  }

  async detectRepo(resolveSshHost?: SshHostResolver): Promise<{ owner: string; repo: string } | null> {
    return await this.rootGitHubRepo(resolveSshHost) ?? this.workspaceGitHubRepo();
  }

  private async bindingRepo(binding: GitHubProjectConfig) {
    if (binding.previousRepo && (!binding.enabled || !binding.owner || !binding.repo)) {
      const match = /^([\w.-]+)\/([\w.-]+)$/.exec(binding.previousRepo);
      return match ? { owner: match[1], repo: match[2] } : null;
    }
    if (binding.owner && binding.repo) return { owner: binding.owner, repo: binding.repo };
    return this.detectRepo();
  }

  /** Embedded settings may only enumerate boards linked to this checkout. */
  async listRepoProjects(): Promise<{
    owner: string | null;
    repo: string | null;
    projects: ListedProject[];
  }> {
    const binding = this.store.getState().githubProject;
    const detected = await this.bindingRepo(binding);
    const owner = detected?.owner ?? null;
    const repo = detected?.repo ?? null;
    if (!owner || !repo) return { owner, repo, projects: [] };
    const projectOwner = binding.projectOwner || binding.owner || owner;
    const query = 'query RailRepositoryProjects($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { projectsV2(first: 100) { nodes { id number title url closed } } } }';
    try {
      const raw = await this.runGh(
        ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${repo}`], projectOwner
      );
      const nodes = JSON.parse(raw).data?.repository?.projectsV2?.nodes;
      // The embedded picker submits a number only. Exclude other owners' same-number boards.
      const linked = Array.isArray(nodes) ? nodes.filter(node => {
        const login = node?.url?.match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\//i)?.[1];
        if (login && login.toLowerCase() !== projectOwner.toLowerCase()) return false;
        return !binding.projectId || node?.id === binding.projectId ||
          (binding.projectNumber && node?.number !== binding.projectNumber);
      }) : [];
      return { owner, repo, projects: parseProjectNodes(linked) };
    } catch {
      return { owner, repo, projects: [] };
    }
  }

  /**
   * Fetch all items on the bound GitHub Projects v2 board. Tries `user` first,
   * then `organization` as separate GraphQL queries (user logins return NOT_FOUND
   * for `organization`, and combining both in one query fails).
   */
  async pullFromProject(): Promise<RemoteProjectItem[]> {
    try {
      return await this.pullSnapshot();
    } catch (error) {
      if (!(error instanceof UnresolvedStatus)) throw error;
      return this.pullSnapshot();
    }
  }

  private async pullSnapshot(): Promise<RemoteProjectItem[]> {
    const gh = this.store.getState().githubProject;
    if (!this.isProjectSource() || !gh.enabled) return [];
    const owner = gh.projectOwner ?? gh.owner;
    if (!owner || !gh.projectNumber) throw new Error('Missing GitHub Project owner or number');
    // Host-created workspaces may only know the owner and project number.
    let projectId = gh.projectId;
    if (!projectId) {
      const { project } = await this.fetchProject(owner, gh.projectNumber, root => `
        query WorkstreamResolveProject($owner: String!, $number: Int!) {
          ${root}(login: $owner) { projectV2(number: $number) { id } }
        }`, {});
      if (!project.id) throw new Error('Cannot resolve GitHub Project ID');
      projectId = project.id;
    }
    const allItems: RemoteProjectItem[] = [];
    let catalog: ReturnType<typeof readCatalog> | undefined;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const { project: page } = await this.fetchProject(owner, gh.projectNumber, buildPullProjectItemsQuery, { cursor });
      const next = readCatalog(page);
      const items = page.items;
      if (page.id !== projectId || !Array.isArray(items?.nodes) ||
          typeof items.pageInfo?.hasNextPage !== 'boolean' ||
          items.nodes.some(n => !n?.id || !('statusValue' in n) || !('content' in n)) ||
          (catalog && JSON.stringify(next) !== JSON.stringify(catalog))) {
        throw new Error('Incomplete or inconsistent GitHub Project page');
      }
      catalog = next;
      const parsed = parseRemoteProjectNodes(items.nodes);
      if (parsed.length !== items.nodes.length || parsed.some((item, i) => {
        const content = items.nodes![i].content as { __typename: string };
        return content.__typename !== 'DraftIssue' && (!item.number || !item.repo || !item.url);
      })) throw new Error('Incomplete GitHub Project item identity');
      allItems.push(...parsed);
      if (!items.pageInfo.hasNextPage) break;
      cursor = items.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new Error('Incomplete GitHub Project pagination');
      seen.add(cursor);
    } while (cursor);

    // Publish a new directory only after validating the entire snapshot.
    const { read: validate } = statusResolver({ ...gh, ...catalog, projectId });
    for (const item of allItems) if (item.number) validate(item);
    this.store.updateState(state => {
      this.assertBinding(gh, state);
      return { githubProject: { ...state.githubProject, ...catalog, projectId } };
    });
    return allItems;
  }

  private assertBinding(gh: GitHubProjectConfig, state = this.store.getState()) {
    const current = state.githubProject;
    if (state.taskSource !== 'github_project' || !current.enabled || current.projectId !== gh.projectId ||
        current.projectOwner !== gh.projectOwner || current.projectNumber !== gh.projectNumber ||
        current.owner !== gh.owner || current.repo !== gh.repo ||
        current.statusFieldId !== gh.statusFieldId) throw new Error('GitHub Project binding changed');
  }

  private async fetchProject(
    owner: string, number: number, query: (root: 'user' | 'organization') => string,
    { cursor, itemId }: { cursor?: string; itemId?: string }
  ) {
    let lastError: unknown;
    for (const root of ['user', 'organization'] as const) {
      const args = ['api', 'graphql', '-f', `query=${query(root)}`, '-f', `owner=${owner}`, '-F', `number=${number}`];
      if (cursor) args.push('-f', `cursor=${cursor}`);
      if (itemId) args.push('-f', `itemId=${itemId}`);
      let raw: string;
      try {
        raw = await this.runGh(args, owner);
      } catch (err) {
        if (itemId && /Could not resolve to a node with the global id/i.test(rawErrorText(err))) {
          throw new MissingProjectItem(rawErrorText(err));
        }
        if (!isGraphQLNotFound(err)) lastError = err;
        continue;
      }
      const parsed = JSON.parse(raw) as {
        data?: Partial<Record<'user' | 'organization', { projectV2?: GraphProject } | null>> & {
          item?: {
            id: string;
            project: { id: string };
            statusValue: StatusOptionValue | null;
            content?: { state?: string; stateReason?: string } | null;
          } | null;
        };
        errors?: Array<{ message: string; type?: string }>;
      };
      const project = parsed.data?.[root]?.projectV2;
      if (parsed.errors?.length) {
        if (project && itemId && parsed.errors.every(e => e.type === 'NOT_FOUND')) {
          throw new MissingProjectItem(`Missing GitHub Project item: ${itemId}`);
        }
        if (!project && parsed.errors.every(e => e.type === 'NOT_FOUND')) continue;
        throw new Error(parsed.errors.map(e => e.message).join(', '));
      }
      if (project) {
        const selected = itemId ? parsed.data?.item : undefined;
        if (itemId && !selected) throw new MissingProjectItem(`Missing GitHub Project item: ${itemId}`);
        if (itemId && (selected?.id !== itemId || selected.project?.id !== project.id ||
            selected.statusValue === undefined)) {
          throw new Error('Cannot confirm GitHub Project item identity or status');
        }
        return { project, item: selected };
      }
    }
    throw lastError ?? new Error(`Project v2 #${number} not found under ${owner}`);
  }

  private projectMetadata(owner: string, number: number, itemId?: string) {
    // Read the selected item's status alongside its catalog, in the same request.
    const item = itemId ? `item: node(id: $itemId) {
      ... on ProjectV2Item {
        id project { id } ${STATUS_VALUE}
        content { ... on Issue { state stateReason } }
      }
    }` : '';
    return this.fetchProject(owner, number, root => `
      query($owner: String!, $number: Int!${itemId ? ', $itemId: ID!' : ''}) {
        ${item}
        ${root}(login: $owner) {
          projectV2(number: $number) {
            ${STATUS_FIELD}
            title
            fields(first: 50) {
              nodes { ... on ProjectV2SingleSelectField { id name options { id name } } }
            }
          }
        }
      }`, { itemId });
  }

  async bindProject(input: {
    owner?: string;
    repo?: string;
    projectNumber: number;
    autoSyncOnTaskUpdate?: boolean;
  }): Promise<GitHubProjectConfig> {
    // Fail before any network call; saveState checks again when the source actually changes.
    this.store.assertTaskSourceSwitchable();
    const binding = this.store.getState().githubProject;
    const detected = await this.bindingRepo(binding);
    const owner = input.owner || detected?.owner;
    const repo = input.repo || detected?.repo;
    if (!owner || !repo) {
      throw new Error('Could not infer GitHub owner/repo from git remote origin. Pass owner and repo explicitly.');
    }

    const projectOwner = input.owner || binding.projectOwner || binding.owner || owner;
    const { project } = await this.projectMetadata(projectOwner, input.projectNumber);
    if (!input.owner && binding.projectId && binding.projectId !== project.id &&
        (!binding.projectNumber || binding.projectNumber === input.projectNumber)) {
      throw new Error('GitHub Project identity changed. Select the board explicitly to rebind.');
    }
    const catalog = readCatalog(project);
    const priorityOptions: Partial<Record<TaskPriority, string>> = {};
    let priorityFieldId: string | undefined;

    for (const node of project.fields?.nodes || []) {
      if (!node || !node.name) continue;
      if (node.name.toLowerCase() === 'priority') {
        priorityFieldId = node.id;
        for (const opt of node.options || []) {
          const priority = projectPriority(opt.name);
          if (priority) priorityOptions[priority] = opt.id;
        }
      }
    }

    const ghConfig: GitHubProjectConfig = {
      enabled: true,
      owner,
      repo,
      projectOwner,
      previousRepo: undefined,
      projectNumber: input.projectNumber,
      projectId: project.id,
      projectTitle: project.title,
      ...catalog,
      priorityFieldId,
      priorityOptions,
      autoSyncOnTaskUpdate: input.autoSyncOnTaskUpdate ??
        projectAutoSync(binding, project.id, projectOwner, input.projectNumber),
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
      lastErrorCode: null,
      lastErrorDetail: null,
    };

    return this.enqueue(async () => {
      this.store.bindGitHubProject(ghConfig);
      this.invalidatePrCache();
      return ghConfig;
    });
  }

  /**
   * Switch back to native tasks. Local records and remote Issues/board stay untouched.
   * `projectId` is kept so a later bind can tell whether it is the same board.
   */
  async unbindProject(): Promise<GitHubProjectConfig> {
    this.store.assertTaskSourceSwitchable();
    return this.enqueue(async () => {
      this.store.assertTaskSourceSwitchable();
      const { owner, repo, previousRepo, projectOwner } = this.store.getState().githubProject;
      const next = this.store.saveState({
        taskSource: 'native',
        githubProject: {
          ...this.store.getState().githubProject,
          enabled: false,
          projectOwner: projectOwner || owner,
          previousRepo: owner && repo ? `${owner}/${repo}` : previousRepo,
          owner: undefined,
          repo: undefined,
          lastError: null,
          lastErrorCode: null,
          lastErrorDetail: null,
        },
      });
      this.invalidatePrCache();
      return next.githubProject;
    });
  }

  async syncTask(task: TaskRecord, parentChanged = false): Promise<TaskRecord> {
    const projectId = this.store.getState().githubProject.projectId;
    return this.enqueue(async () => {
      if (!this.isProjectSource() || task.taskSource === 'native' ||
          projectId !== this.store.getState().githubProject.projectId) return task;
      const latest = this.store.requireActiveTask(task.id);
      const pushed = await this.pushTask(latest, { parentChanged });
      if (adoptIssueIds(this.store) === 0 || !pushed.githubIssue) return pushed;
      const { owner, repo, number } = pushed.githubIssue;
      return this.store.requireActiveTask(this.store.resolveTaskId(`${owner}/${repo}#${number}`));
    });
  }

  // Sub-issues are an Issue relationship, independent of the board's Status field.
  private async syncParent(task: TaskRecord, owner: string): Promise<void> {
    if (!task.parentTaskId || !task.githubIssue?.nodeId) return;
    const parent = this.store.readTask(task.parentTaskId);
    if (parent?.taskSource !== task.taskSource || !parent.githubIssue?.nodeId) return;
    await this.runGh([
      'api', 'graphql', '-H', 'GraphQL-Features: sub_issues',
      '-f', 'query=mutation($parentId: ID!, $subId: ID!) { addSubIssue(input: { issueId: $parentId, subIssueId: $subId }) { issue { number } subIssue { number } } }',
      '-f', `parentId=${parent.githubIssue.nodeId}`,
      '-f', `subId=${task.githubIssue.nodeId}`,
    ], owner).catch(() => {
      // Already linked or unsupported on repo.
    });
  }

  /** A label is only for filtering, so a failure must not hold up the task. */
  private async labelResearch(ref: { repo: string; number: number }, owner: string): Promise<void> {
    const repo = `${owner}/${ref.repo}`;
    const label = '调研';
    // Fails when the repository has it already.
    await this.runGh(['label', 'create', label, '-R', repo, '--description', 'Ends without a pull request'], owner).catch(() => {});
    await this.runGh(['issue', 'edit', String(ref.number), '-R', repo, '--add-label', label], owner).catch(() => {});
  }

  // 自动完成不能借用显式选列的写入权限。网络重试也必须重读卡片和选项表。
  private async pushAutoDone(task: TaskRecord, gh: GitHubProjectConfig): Promise<TaskRecord> {
    const { owner, projectNumber } = gh;
    const itemId = task.githubIssue?.projectItemId;
    if (!owner || !projectNumber || !itemId) return task;
    const stillPending = (current: TaskRecord) => current.githubIssue?.projectItemId === itemId &&
      current.githubAutoDone === task.githubAutoDone && current.githubStatusPending;
    return this.withGhRetries(async () => {
      const { project, item } = await this.projectMetadata(gh.projectOwner ?? owner, projectNumber, itemId);
      this.assertBinding(gh);
      const catalog = readCatalog(project);
      if (!item || project.id !== gh.projectId || catalog.statusFieldId !== gh.statusFieldId) {
        throw new Error('无法确认看板卡片或状态字段。');
      }
      const current = this.store.requireActiveTask(task.id);
      if (!stillPending(current)) return current;
      const statuses = statusResolver({ ...gh, ...catalog });
      if (item.statusValue !== null && !item.statusValue.optionId) {
        throw new UnresolvedStatus('无法确认看板当前列的选项 ID。');
      }
      const remote = statuses.read({ itemId, ...readStatusValue(item.statusValue) });
      const done = statuses.byKey.get('done');
      this.store.saveState({ githubProject: { ...this.store.getState().githubProject, ...catalog } });
      let status = remote;
      const stillClosed = item.content?.state === 'CLOSED' && item.content.stateReason !== 'NOT_PLANNED';
      if ((task.githubAutoDone === 'merge' || stillClosed) && canAutoComplete(remote) && done?.writable && done.optionId) {
        await this.runGh([
          'project', 'item-edit', '--project-id', project.id, '--id', itemId,
          '--field-id', catalog.statusFieldId, '--single-select-option-id', done.optionId,
        ], owner, { retry: false });
        status = 'done';
      }
      this.assertBinding(gh);
      const latest = this.store.requireActiveTask(task.id);
      if (!stillPending(latest)) return latest;
      const updated = this.store.updateTask(task.id, {
        status, githubStatusPending: false,
        githubIssue: { ...latest.githubIssue!, lastSyncedAt: new Date().toISOString() },
        preserveUpdatedAt: latest.status === status,
      });
      if (isTerminalStatus(status)) this.store.archiveTerminalWorkersForTask(task.id);
      return updated;
    });
  }

  private async pushTask(
    task: TaskRecord,
    { afterPull, restoreItem, parentChanged }: { afterPull?: boolean; restoreItem?: boolean; parentChanged?: boolean }
  ): Promise<TaskRecord> {
    const gh = this.store.getState().githubProject;
    // A native task must never become a remote Issue.
    if (!this.isProjectSource() || task.taskSource === 'native') return task;
    if (!gh.enabled || !gh.owner || !gh.repo || !gh.projectNumber || !gh.projectId) {
      return task;
    }

    // Timestamp inference and automatic restores require a full pull to
    // resolve the Issue and its Status before any write.
    if ((!afterPull && task.githubIssue && (needsLegacyStatusCheck(task) || task.githubStatusRestore)) ||
        (!restoreItem && !task.githubStatusPending && task.githubIssue?.projectItemId)) {
      await this.syncParent(task, gh.owner);
      return this.store.requireActiveTask(task.id);
    }

    let ref = task.githubIssue ? { ...task.githubIssue } : null;
    // Persist intent before creating an Issue or adding a missing item.
    // Only an explicit local selection may bypass the empty-Status check.
    const pinItemStatus = (current: TaskRecord) => {
      const automatic = needsLegacyStatusCheck(current) || !current.githubStatusPending;
      if (!automatic && current.githubStatusOptionId) return current;
      return this.store.updateTask(current.id, {
        githubStatusPending: true,
        githubStatusRestore: automatic ? true : undefined,
        preserveUpdatedAt: true,
      });
    };
    const saveRef = (githubIssue: GitHubIssueRef) => {
      this.assertBinding(gh);
      this.store.updateTask(task.id, {
        githubIssue,
        preserveUpdatedAt: true,
      });
    };

    try {
      if (task.githubAutoDone) {
        const updated = await this.pushAutoDone(task, gh);
        if (parentChanged) await this.syncParent(updated, gh.owner);
        return updated;
      }
      // An explicit false after a board switch must stay read-only.
      if (!ref?.projectItemId && needsLegacyStatusCheck(task)) {
        task = pinItemStatus(this.store.requireActiveTask(task.id));
      }
      let statuses = statusResolver(gh);
      const expected = task.githubStatusOptionId ?? statuses.byKey.get(task.status)?.optionId;
      let remoteStatus: TaskStatus | undefined;
      if (!afterPull) {
        const metadata = await this.projectMetadata(gh.projectOwner ?? gh.owner, gh.projectNumber, ref?.projectItemId).catch(error => {
          if (error instanceof MissingProjectItem) return null;
          throw error;
        });
        this.assertBinding(gh);
        if (!metadata && ref) {
          // A deleted node alone cannot authorize item-add. Verify absence in a
          // complete snapshot and reuse the Issue's new item if it was re-added.
          const items = await this.pullFromProject();
          this.assertBinding(gh);
          const repo = `${ref.owner}/${ref.repo}`.toLowerCase();
          const number = ref.number;
          const existing = items.find(i => i.repo?.toLowerCase() === repo && i.number === number);
          statuses = statusResolver(this.store.getState().githubProject);
          if (existing) {
            ref.projectItemId = existing.itemId;
            remoteStatus = statuses.read(existing);
          } else {
            restoreItem = true;
          }
        } else if (metadata) {
          const { project, item } = metadata;
          const catalog = readCatalog(project);
          if (project.id !== gh.projectId || gh.statusFieldId !== catalog.statusFieldId) {
            throw new Error('GitHub Project Status field changed. Refresh the board.');
          }
          Object.assign(gh, catalog);
          statuses = statusResolver(gh);
          if (item) remoteStatus = statuses.read({ itemId: item.id, ...readStatusValue(item.statusValue) });
          this.store.saveState({ githubProject: { ...this.store.getState().githubProject, ...catalog } });
        }
      }
      const target = statuses.target(task, expected);
      const optionId = target && statuses.byKey.get(target)?.optionId;
      if (!target || !optionId || !gh.statusFieldId) {
        throw new Error(`Unavailable GitHub Status: ${task.status}. Select a current option.`);
      }
      // A newer selection may share the same key but refer to a replacement ID.
      const superseded = (current: TaskRecord) => current.status !== task.status ||
        (current.githubStatusOptionId !== undefined && current.githubStatusOptionId !== optionId);
      const beforeCreate = this.store.requireActiveTask(task.id);
      if (superseded(beforeCreate)) return beforeCreate;
      if (restoreItem) task = pinItemStatus(beforeCreate);
      if (target !== task.status) {
        task = this.store.updateTask(task.id, {
          status: target, githubStatusPending: task.githubStatusPending, preserveUpdatedAt: true,
        });
      }
      if (!ref) {
        const body = [
          task.notes || 'Managed by harness-workstream.',
          '',
          `<!-- harness-workstream:task ${task.id} -->`,
        ].join('\n');
        const createdUrl = await this.runGh(
          ['issue', 'create', '-R', `${gh.owner}/${gh.repo}`, '--title', task.title, '--body', body],
          gh.owner
        );
        const numMatch = /\/issues\/(\d+)/.exec(createdUrl);
        if (!numMatch) throw new Error(`Unexpected gh issue create output: ${createdUrl}`);
        const number = Number(numMatch[1]);
        ref = { owner: gh.owner, repo: gh.repo, number, url: createdUrl };
        saveRef(ref);
        if (task.fields.research === true) await this.labelResearch(ref, gh.owner);
      }
      if (!ref.nodeId) {
        ref.nodeId = await this.runGh(
          ['issue', 'view', String(ref.number), '-R', `${ref.owner}/${ref.repo}`, '--json', 'id', '--jq', '.id'],
          gh.owner
        );
        saveRef(ref);
      }

      if (restoreItem || !ref.projectItemId) {
        this.assertBinding(gh);
        const current = this.store.requireActiveTask(task.id);
        if (superseded(current)) return current;
        const itemJson = await this.runGh(
          ['project', 'item-add', String(gh.projectNumber), '--owner', gh.projectOwner ?? gh.owner, '--url', ref.url, '--format', 'json'],
          gh.owner
        );
        ref.projectItemId = (JSON.parse(itemJson) as { id?: string }).id;
        if (!ref.projectItemId) throw new Error('Missing GitHub Project item ID');
        if (restoreItem) ref.lastSyncedAt = undefined;
        saveRef(ref);
      }

      this.assertBinding(gh);
      const latest = this.store.requireActiveTask(task.id);
      if (superseded(latest)) return latest;
      const itemId = ref.projectItemId;
      const stillRestoring = (current: TaskRecord) => current.githubStatusRestore &&
        current.githubStatusPending && current.githubIssue?.projectItemId === itemId && !superseded(current);
      let restoredStatus: TaskStatus | undefined;
      if (latest.githubStatusPending && remoteStatus !== target) {
        const edit = [
          'project', 'item-edit', '--project-id', gh.projectId, '--id', itemId,
          '--field-id', gh.statusFieldId, '--single-select-option-id', optionId,
        ];
        if (latest.githubStatusRestore) {
          const { owner, projectNumber } = gh;
          // Retry the read/check/write as a unit. A lost response can mean
          // either our write or another board user's selection already won.
          restoredStatus = await this.withGhRetries(async () => {
            const { project, item } = await this.projectMetadata(gh.projectOwner ?? owner, projectNumber, itemId);
            this.assertBinding(gh);
            const catalog = readCatalog(project);
            if (!item || project.id !== gh.projectId || catalog.statusFieldId !== gh.statusFieldId) {
              throw new Error('Cannot confirm GitHub Project item or Status field');
            }
            const current = this.store.requireActiveTask(task.id);
            if (!stillRestoring(current)) return;
            const fresh = statusResolver({ ...gh, ...catalog });
            const value = item.statusValue;
            if (value !== null && !value.optionId) throw new UnresolvedStatus('Missing GitHub Status option ID');
            const status = value === null ? fresh.target(current, optionId) :
              fresh.read({ itemId, statusOptionId: value.optionId });
            if (!status) throw new UnresolvedStatus(`Unavailable GitHub Status: ${current.status}. Select a current option.`);
            this.store.saveState({ githubProject: { ...this.store.getState().githubProject, ...catalog } });
            if (value === null) await this.runGh(edit, owner, { retry: false });
            return status;
          });
          if (!restoredStatus) return this.store.requireActiveTask(task.id);
        } else {
          await this.runGh(edit, gh.owner);
        }
      }

      // Acknowledging an already matching option alone must be read-only.
      if (remoteStatus !== target || parentChanged) await this.syncParent(latest, gh.owner);

      this.assertBinding(gh);
      const current = this.store.requireActiveTask(task.id);
      if (superseded(current) || (latest.githubStatusRestore && !stillRestoring(current))) return current;
      if (!latest.githubStatusPending) return current;
      ref.lastSyncedAt = new Date().toISOString();
      const updated = this.store.updateTask(task.id, {
        githubIssue: ref,
        status: restoredStatus,
        githubStatusPending: false,
        addLinks: [{ url: { url: ref.url, label: `#${ref.number}` } }],
        preserveUpdatedAt: true,
      });
      if (restoredStatus && isTerminalStatus(updated.status)) this.store.archiveTerminalWorkersForTask(updated.id);
      this.saveSyncStatus({
        lastError: null,
        lastErrorCode: null,
        lastErrorDetail: null,
      });
      return updated;
    } catch (err) {
      const classified = classifyGitHubError(err);
      this.saveSyncStatus({
        lastError: classified.message,
        lastErrorCode: classified.code,
        lastErrorDetail: classified.detail,
      });
      throw err;
    }
  }

  /**
   * Bidirectional incremental sync: pull remote Project v2 items first
   * (creating/updating local tasks via `reconcileRemoteProjectItems`), then
   * push only the tasks that actually need it (unlinked or drifted) as
   * selected by `selectTasksNeedingPush`.
   *
   * Single-flight: concurrent calls coalesce into one in-flight run.
   * Returns `{ synced, pulledCreated, pulledUpdated, pushed, errors }` where
   * `synced` is the total number of tasks touched for backward compatibility.
   */
  async syncAllTasks(): Promise<{
    synced: number;
    pulledCreated: number;
    pulledUpdated: number;
    pushed: number;
    errors: Array<{ taskId: string; error: string }>;
  }> {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = this.enqueue(async () => {
      const result = await this.runSyncAllTasks();
      if (this.isProjectSource()) adoptIssueIds(this.store);
      return result;
    }).finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  /** Apply a completed board read without a second fetch or any outbound writes. */
  applyRemoteItems(remoteItems: RemoteProjectItem[], options?: { createOnly?: boolean }) {
    if (!this.isProjectSource() || !this.store.getState().githubProject.enabled) {
      throw new Error('Inactive GitHub Project binding');
    }
    const errors: Array<{ taskId: string; error: string }> = [];
    let pulledCreated = 0;
    let pulledUpdated = 0;
    const { tasks } = this.store.listTasks();
    const { updates, creates } = reconcileRemoteProjectItems(tasks, remoteItems, this.store.getState().githubProject);

    // A creation receipt can fill a missing task, but cannot supersede a host edit.
    for (const u of options?.createOnly ? [] : updates) {
      try {
        const updated = this.store.updateTask(u.taskId, u.patch);
        pulledUpdated += 1;
        if (u.patch.status && isTerminalStatus(updated.status)) this.store.archiveTerminalWorkersForTask(updated.id);
      } catch (err) {
        errors.push({ taskId: u.taskId, error: err instanceof Error ? err.message : String(err) });
      }
    }

    for (const c of creates) {
      try {
        const created = this.store.createTask({
          importedIssue: c.githubIssue,
          title: c.title,
          notes: c.notes,
          status: c.status,
          priority: c.priority,
          taskSource: 'github_project',
          links: c.githubIssue?.url
            ? [{ url: { url: c.githubIssue.url, label: `#${c.githubIssue.number}` } }]
            : [],
        });
        if (c.githubAutoDone) {
          this.store.updateTask(created.id, { githubStatusPending: true, githubAutoDone: c.githubAutoDone, preserveUpdatedAt: true });
        }
        pulledCreated += 1;
      } catch (err) {
        errors.push({ taskId: 'remote', error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { pulledCreated, pulledUpdated, errors };
  }

  private async runSyncAllTasks(): Promise<{
    synced: number;
    pulledCreated: number;
    pulledUpdated: number;
    pushed: number;
    errors: Array<{ taskId: string; error: string }>;
  }> {
    const gh = this.store.getState().githubProject;
    const errors: Array<{ taskId: string; error: string }> = [];
    let pulledCreated = 0;
    let pulledUpdated = 0;
    let pushed = 0;
    if (!this.isProjectSource()) return { synced: 0, pulledCreated, pulledUpdated, pushed, errors };

    let remoteItems: RemoteProjectItem[] = [];
    const bound = Boolean(gh.enabled && gh.owner && gh.projectNumber);

    // --- Pull: remote -> local ---
    if (bound) {
      try {
        remoteItems = await this.pullFromProject();
        const applied = this.applyRemoteItems(remoteItems);
        pulledCreated = applied.pulledCreated;
        pulledUpdated = applied.pulledUpdated;
        errors.push(...applied.errors);
      } catch (err) {
        const classified = classifyGitHubError(err);
        this.saveSyncStatus({
          lastError: classified.message,
          lastErrorCode: classified.code,
          lastErrorDetail: classified.detail,
        });
        errors.push({ taskId: 'pull', error: classified.message });
        // Pull failed — remoteItems is empty, so every linked task would look
        // missing and trigger unnecessary pushes. Bail out early.
        return { synced: 0, pulledCreated, pulledUpdated, pushed, errors };
      }
    }

    // --- Push: local -> remote, incremental subset only ---
    const { tasks } = this.store.listTasks();
    if (!bound || !gh.repo || errors.length) return { synced: pulledCreated + pulledUpdated, pulledCreated, pulledUpdated, pushed, errors };
    const needingPush = selectTasksNeedingPush(tasks, remoteItems, this.store.getState().githubProject);
    const itemIds = new Set(remoteItems.map(item => item.itemId));
    // The rest match the board. Stamp them so a later board edit is not mistaken for stale.
    const pushing = new Set(needingPush.map((t) => t.id));
    for (const task of tasks) {
      const gi = task.githubIssue;
      if (pushing.has(task.id) || !gi?.lastSyncedAt || task.updatedAt <= gi.lastSyncedAt) continue;
      this.store.updateTask(task.id, {
        githubIssue: { ...gi, lastSyncedAt: new Date().toISOString() },
        preserveUpdatedAt: true,
      });
    }
    let synced = 0;
    for (const task of needingPush) {
      try {
        // Rebinding clears projectItemId. Only an item known to have existed
        // on this board can carry its synchronized status across an item-add.
        const oldId = task.githubIssue?.projectItemId;
        const restoreItem = !!oldId && !itemIds.has(oldId);
        await this.pushTask(task, { afterPull: true, restoreItem });
        synced += 1;
        const initialStatus = !oldId && needsLegacyStatusCheck(task);
        if (restoreItem || !task.githubIssue || task.githubStatusPending || initialStatus) pushed += 1;
      } catch (err) {
        errors.push({ taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    const totalTouched = synced + pulledCreated + pulledUpdated;
    if (totalTouched > 0 || errors.length === 0) {
      this.saveSyncStatus({
        lastSyncedAt: new Date().toISOString(),
        // Only clear error fields when the whole run was clean; partial
        // failures keep the last classified error visible.
        ...(errors.length === 0 ? { lastError: null, lastErrorCode: null, lastErrorDetail: null } : {}),
      });
    }
    return { synced: totalTouched, pulledCreated, pulledUpdated, pushed, errors };
  }

  /**
   * Non-blocking auto-sync trigger. Fires `syncAllTasks()` in the background
   * when the project is bound/enabled, no sync is in flight, and the last
   * successful sync is older than `minIntervalMs` (or never ran). Returns
   * `true` when a sync was kicked off, `false` otherwise.
   */
  maybeAutoSync(minIntervalMs = 60_000): boolean {
    const gh = this.store.getState().githubProject;
    if (!this.isProjectSource() || !gh.enabled || !gh.owner || !gh.repo || !gh.projectNumber || !gh.projectId) {
      return false;
    }
    if (this.syncInFlight) return false;
    const last = gh.lastSyncedAt ? Date.parse(gh.lastSyncedAt) : 0;
    if (Number.isFinite(last) && last > 0 && Date.now() - last < minIntervalMs) {
      return false;
    }
    // Fire-and-forget; errors are captured inside syncAllTasks via lastError.
    void this.syncAllTasks().catch(() => undefined);
    return true;
  }

  private prGeneration = 0;

  private invalidatePrCache(): void {
    this.prGeneration++;
    this.prCache = null;
  }

  async prRepo(expectedRepo?: string) {
    const { owner, repo } = this.store.getState().githubProject;
    if (owner && repo) return { owner, repo };
    if (!expectedRepo) return this.detectRepo();
    const expected = expectedRepo.trim().toLowerCase();
    const detected = await this.detectRepo();
    if (detected && `${detected.owner}/${detected.repo}`.toLowerCase() === expected) return detected;
    if (!fs.existsSync(path.join(this.store.workspaceRoot, '.git'))) {
      const matched = this.workspaceGitHubRepo(expectedRepo);
      if (matched) return matched;
    }
    return detected;
  }

  private async deleteMergedRef(
    owner: string,
    fullRepo: string,
    repository?: { id?: string; nameWithOwner?: string },
    branch?: string,
    sha?: string
  ): Promise<RemoteBranchResult> {
    if (!repository?.id || repository.nameWithOwner?.toLowerCase() !== fullRepo.toLowerCase() ||
        !branch || !sha || !/^[0-9a-f]{40}$/.test(sha) || /^0+$/.test(sha)) {
      return { status: 'skipped', reason: 'Missing same-repository head or expected commit' };
    }
    try {
      const raw = await this.runGh([
        'api', 'graphql', '-f', `query=${DELETE_MERGED_REF}`,
        '-f', `repo=${repository.id}`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${sha}`,
      ], owner, { retry: false });
      const response = JSON.parse(raw);
      if (!response.errors?.length && response.data?.updateRefs) return { status: 'removed' };
    } catch {
      // A concurrent push, unsupported mutation or lost response must never trigger a second delete.
    }
    return { status: 'skipped', reason: 'Conditional deletion not confirmed. No retry or unconditional fallback.' };
  }

  /** A successful merge command may only have queued the PR. Require independent confirmation. */
  async mergePullRequest(input: {
    prNumber: number;
    expectedRepo: string;
    expectedHeadOid?: string;
    method?: MergeMethod;
    deleteBranch?: boolean;
  }) {
    const expectedHeadOid = input.expectedHeadOid?.toLowerCase();
    if (expectedHeadOid !== undefined && !/^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedHeadOid)) {
      throw new Error('Invalid reviewed commit.');
    }
    const method: MergeMethod = input.method ?? 'squash';
    const target = await this.prRepo(input.expectedRepo);
    if (!target) throw new Error('Could not infer GitHub owner/repo from git remote origin or project binding.');
    const { owner, repo } = target;
    const fullRepo = `${owner}/${repo}`;
    if (input.expectedRepo?.toLowerCase() !== fullRepo.toLowerCase()) {
      throw new Error('GitHub repository changed. Refresh before merging.');
    }

    const args = [
      'pr',
      'merge',
      String(input.prNumber),
      '-R',
      fullRepo,
      '--' + method,
      ...(expectedHeadOid ? ['--match-head-commit', expectedHeadOid] : []),
    ];
    // Avoid gh --delete-branch: it can act on a local checkout before confirmation.
    try {
      await this.runGh(args, owner);
    } catch (err) {
      if (!shouldFallbackToRestMerge(err)) throw err;
      await this.mergePullRequestViaRest(fullRepo, input.prNumber, method, owner, expectedHeadOid);
    }

    this.invalidatePrCache();
    const unconfirmed = (reason: string) => ({
      merged: false as const, prNumber: input.prNumber, method, taskId: null, issueClosed: false, reason,
    });
    const prUrl = `https://github.com/${fullRepo}/pull/${input.prNumber}`;
    let view: ClosingIssues & {
      url?: string;
      state?: string;
      headRefName?: string;
      headRefOid?: string;
      isCrossRepository?: boolean;
      headRepository?: { id?: string; nameWithOwner?: string };
    };
    try {
      view = JSON.parse(await this.runGh(
        ['pr', 'view', String(input.prNumber), '-R', fullRepo, '--json', 'url,state,headRefName,headRefOid,isCrossRepository,headRepository,body,closingIssuesReferences'],
        owner
      ));
      if (view?.state !== 'MERGED') return unconfirmed(`Merge not confirmed (state: ${view?.state || 'unknown'}).`);
      if (expectedHeadOid && view.headRefOid?.toLowerCase() !== expectedHeadOid) {
        return unconfirmed('PR head changed. Refresh and review the new commit.');
      }
      if (view.url && view.url.toLowerCase() !== prUrl.toLowerCase()) return unconfirmed('Unexpected PR URL.');
    } catch {
      return unconfirmed('Could not verify the PR merge state. Refresh and check GitHub.');
    }
    // Only a same-repository head can identify a local worker or authorize remote deletion.
    const headRefName = view.isCrossRepository === false ? view.headRefName : undefined;
    const headSha = view.headRefOid;
    const current = await this.prRepo(input.expectedRepo);
    if (!current || !sameRepo(current, target)) return unconfirmed('GitHub repository changed during merge.');
    const active = this.store.getTaskSource();
    const taskIds: string[] = [];
    const syncErrors: string[] = [];
    let issueClosed = false;

    // 与全量对账串行，避免逐条调用 syncTask 触发编号迁移，使同批后续任务的 ID 失效。
    const board = this.store.getState().githubProject;
    await this.enqueue(async () => {
      // 两个任务源一起匹配，避免把隐藏任务的明确关联误归给当前源的弱匹配。
      const all = this.store.listAllTasks().tasks;
      const linked = linkedPrTasks(
        [...all.filter(t => t.taskSource === active), ...all.filter(t => t.taskSource !== active)],
        fullRepo, input.prNumber, view
      );
      for (const task of linked) {
        if (task.taskSource !== active) continue;
        let gi = task.githubIssue;
        try {
          if (task.taskSource === 'github_project') this.assertBinding(board);
          const current = this.store.requireActiveTask(task.id);
          taskIds.push(task.id);
          if (current.taskSource === 'github_project' && board.projectId) {
            // 没有已绑定的卡片时不能猜测列，也不能把缺失卡片重新加入看板。
            const explicit = current.githubStatusPending && !current.githubAutoDone && !current.githubStatusRestore;
            if (current.githubIssue?.projectItemId && (!explicit || canAutoComplete(current.status))) {
              const pending = this.store.updateTask(task.id, {
                githubStatusPending: true, githubAutoDone: 'merge', preserveUpdatedAt: true,
              });
              gi = (await this.pushTask(pending, {})).githubIssue;
            }
          } else if (current.taskSource === 'native' || canAutoComplete(current.status) || current.status === 'done') {
            if (current.status !== 'done') this.store.updateTask(task.id, { status: 'done' });
            this.store.archiveTerminalWorkersForTask(task.id);
          }
        } catch {
          syncErrors.push(`${task.id} 完成状态或归档同步失败`);
        }

        if (!this.isProjectSource() || !gi?.number || gi.url.endsWith(`/pull/${gi.number}`)) continue;
        try {
          this.assertBinding(board);
          const state = await this.runGh(
            ['issue', 'view', String(gi.number), '-R', `${gi.owner}/${gi.repo}`, '--json', 'state', '--jq', '.state'],
            gi.owner
          );
          if (state.trim().toUpperCase() === 'OPEN') {
            this.assertBinding(board);
            await this.runGh(
              ['issue', 'close', String(gi.number), '-R', `${gi.owner}/${gi.repo}`, '--reason', 'completed'],
              gi.owner
            );
            issueClosed = true;
          }
        } catch {
          syncErrors.push(`${task.id} 关联 Issue 关闭失败`);
        }
      }
    });

    const remoteBranch: RemoteBranchResult = input.deleteBranch === false
      ? { status: 'skipped', reason: 'Branch deletion disabled' }
      : await this.deleteMergedRef(owner, fullRepo, view.headRepository, headRefName, headSha);
    return {
      merged: true as const, prNumber: input.prNumber, method, taskId: taskIds[0] ?? null, taskIds,
      syncErrors, issueClosed, headRefName, headSha, remoteBranch,
    };
  }

  private async mergePullRequestViaRest(
    fullRepo: string,
    prNumber: number,
    method: MergeMethod,
    owner: string,
    expectedHeadOid?: string
  ): Promise<void> {
    const pullPath = `repos/${fullRepo}/pulls/${prNumber}`;

    const alreadyMerged = await this.runGh(['api', pullPath, '--jq', '.merged'], owner).catch(() => '');
    // The failed `gh pr merge` may have merged server-side before the response was lost.
    if (alreadyMerged !== 'true') {
      try {
        const args = ['api', '-X', 'PUT', `${pullPath}/merge`, '-f', `merge_method=${method}`];
        if (expectedHeadOid) args.push('-f', `sha=${expectedHeadOid}`);
        await this.runGh(args, owner);
      } catch (err) {
        // Same for a retried PUT, which then answers 405 for the merged PR.
        const state = await this.runGh(['api', pullPath, '--jq', '.merged'], owner).catch(() => '');
        if (state !== 'true') throw err;
      }
    }
  }

  private prCache: { repo: string; at: number; prs: PullRequestSummary[] } | null = null;

  async listPullRequests(forceRefresh = false): Promise<{
    repo: string | null;
    prs: PullRequestSummary[];
  }> {
    const generation = this.prGeneration;
    const target = await this.prRepo();
    if (generation !== this.prGeneration) throw new Error('PR list changed during refresh. Refresh again.');
    if (!target) return { repo: null, prs: [] };
    const { owner, repo } = target;
    const fullRepo = `${owner}/${repo}`;
    if (!forceRefresh && this.prCache && this.prCache.repo === fullRepo && Date.now() - this.prCache.at < 15000) {
      return { repo: fullRepo, prs: this.prCache.prs };
    }
    const raw = await this.runGh(
      [
        'pr',
        'list',
        '-R',
        fullRepo,
        '--state',
        'all',
        '--limit',
        '40',
        '--json',
        'number,title,state,url,headRefName,headRefOid,additions,deletions,updatedAt,isDraft,statusCheckRollup',
      ],
      owner
    );
    const parsed = JSON.parse(raw) as Array<{
      number: number;
      title: string;
      state: 'OPEN' | 'MERGED' | 'CLOSED';
      url: string;
      headRefName: string;
      headRefOid?: string;
      additions?: number;
      deletions?: number;
      updatedAt: string;
      isDraft?: boolean;
      statusCheckRollup?: Array<{ state?: string; conclusion?: string; status?: string }> | null;
    }>;
    const prs: PullRequestSummary[] = parsed.map((p) => {
      const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
      let ciStatus: PullRequestSummary['ciStatus'] = 'none';
      if (checks.length > 0) {
        const hasFail = checks.some((c) => {
          const v = (c.conclusion || c.state || '').toUpperCase();
          return v === 'FAILURE' || v === 'ERROR' || v === 'CANCELLED' || v === 'TIMED_OUT' || v === 'ACTION_REQUIRED';
        });
        const allPassed = checks.every((c) =>
          (!c.status || c.status === 'COMPLETED') &&
          (c.conclusion || c.state) === 'SUCCESS' && (!c.state || c.state === 'SUCCESS')
        );
        ciStatus = hasFail ? 'fail' : allPassed ? 'pass' : 'pending';
      }
      return {
        number: p.number,
        title: p.title,
        state: p.state,
        isDraft: Boolean(p.isDraft),
        url: p.url,
        headRefName: p.headRefName || '',
        headRefOid: p.headRefOid,
        repo,
        additions: typeof p.additions === 'number' ? p.additions : 0,
        deletions: typeof p.deletions === 'number' ? p.deletions : 0,
        updatedAt: p.updatedAt,
        ciStatus,
      };
    });
    const current = await this.prRepo();
    if (generation !== this.prGeneration || !current || !sameRepo(current, target)) {
      throw new Error('PR list changed during refresh. Refresh again.');
    }
    this.prCache = { repo: fullRepo, at: Date.now(), prs };
    return { repo: fullRepo, prs };
  }
}

interface GraphProject {
  statusField?: { id: string; options: StatusOption[] };
  items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: Record<string, unknown>[] };
  id: string;
  title: string;
  fields?: {
    nodes?: Array<{
      id?: string;
      name?: string;
      options?: Array<{ id: string; name: string }>;
    }>;
  };
}
