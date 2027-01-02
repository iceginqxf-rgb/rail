import {
  answerText, approvedPrNumbers, hasMergeAction, isHoldAnswer, isMergeApprovalAnswer, isQuestionLikeAnswer, mergeClause, resolvePrApproval,
} from '../../core/server/github/pr-approval';
import { normalizeQuestionAnswers } from '../../core/server/question-answers';
import type { PendingQuestionSet, TaskRecord, WorkerRunMeta, WorkspaceCapabilities } from '../types';

export { isMergeApprovalAnswer };

type Question = PendingQuestionSet['questions'][number];
type Answer = { header: string; question: string; answer: string | string[]; custom?: boolean };

// A merge is hard to undo, so a bare "#N" counts only when it sits right next to a PR or merge word.
const PR_HEAD_RE =
  /(?:(?<![a-z])(?:PRs?|pull\s+requests?)\s*[:：]?\s*#?|\/pull\/|(?:合并|合入|(?<![a-z])merge)\s*(?:(?:both|the)\s+)?#)(\d+)(?!\d|\s*(?:个|files?\b|commits?\b))/gi;
const PR_NEXT_RE =
  /(?:\s*(?:和|与|及|、|，|,|&|and\b))+\s*(?:PRs?\s*)?(?:#(\d+)|(\d+)(?=\s*(?:$|[)）。；;？?！!、，,&]|和|与|及|and\b|合并|合入)))/iy;
const PR_BEFORE_VERB_RE =
  /#\d+(?:(?:\s*(?:和|与|及|、|，|,|&|and\b))+\s*#\d+)*(?=\s*(?:可以|是否|能否)\s*(?:合并|合入))/gi;

function unique(numbers: number[]): number[] {
  return [...new Set(numbers.filter((n) => n > 0))];
}

/** PR numbers referenced by one piece of text, in order of appearance. */
function findPrNumbers(text: string): number[] {
  const explicit = mergeClause(text, 'question');
  if (explicit?.length) return unique(explicit);
  const found: Array<{ at: number; n: number }> = [];
  for (const head of text.matchAll(PR_HEAD_RE)) {
    found.push({ at: head.index, n: Number(head[1]) });
    PR_NEXT_RE.lastIndex = head.index + head[0].length;
    for (let next = PR_NEXT_RE.exec(text); next; next = PR_NEXT_RE.exec(text)) {
      found.push({ at: next.index, n: Number(next[1] ?? next[2]) });
    }
  }
  for (const run of text.matchAll(PR_BEFORE_VERB_RE)) {
    for (const ref of run[0].matchAll(/\d+/g)) {
      found.push({ at: run.index + ref.index, n: Number(ref[0]) });
    }
  }
  return unique(found.sort((a, b) => a.at - b.at).map((f) => f.n));
}

// `context` often mentions other PRs in passing, so it only counts when the ask itself names none.
function questionPrNumbers(q: Question): number[] {
  const asked = [q.question, ...q.options.filter(isMergeApprovalAnswer)];
  const named = unique(asked.flatMap(findPrNumbers));
  return named.length > 0 ? named : findPrNumbers(q.context ?? '');
}

/** Mentions for display and routing only. They do not authorize a merge. */
export function extractMergeablePrNumbers(set: PendingQuestionSet, tasks: TaskRecord[]): number[] {
  if (hasMergeAction(set)) return unique(set.questions.flatMap(q => q.mergeAction?.prNumbers ?? []));
  const mergeOptions = set.questions.flatMap((q) => q.options.filter(isMergeApprovalAnswer));
  const perOption = mergeOptions.map(findPrNumbers);
  // Options outrank prose, but only if none of them is an open-ended "merge all".
  if (perOption.length > 0 && perOption.every((numbers) => numbers.length > 0)) {
    return unique(perOption.flat());
  }

  const fromQuestions = unique(set.questions.flatMap(questionPrNumbers));
  if (fromQuestions.length > 0) return fromQuestions;

  const fromDetails = unique(set.questions.flatMap((q) => findPrNumbers(q.detailedContext ?? '')));
  if (fromDetails.length > 0) return fromDetails;

  if (set.prUrls) return unique(set.prUrls.flatMap(findPrNumbers));
  const task = set.taskId ? tasks.find((t) => t.id === set.taskId) : undefined;
  return unique(
    (task?.links ?? []).flatMap((link) => ('pr_url' in link ? findPrNumbers(link.pr_url) : []))
  );
}

// Acceptance needs explicit wording: a bare "approve" also answers plan approval cards.
const ACCEPT_RE =
  /验收通过|通过验收|确认验收|同意验收|确认完成|标记?为?(?:已?完成|\s*done)|驗收通過|通過驗收|確認驗收|同意驗收|確認完成|標記?為?(?:已?完成|\s*done)|\bmark(?:ed)?\b[^.;,]{0,30}\bdone\b|\baccept(?:ed)?\b(?:\s+(?:the\s+)?(?:deliverables?|delivery|work|results?)\b|\s*(?:&|and)\s*(?:mark|close)\b|\s*(?:\(recommended\))?\s*$)|\bsign[- ]?off\b/i;
const NOT_ACCEPT_RE =
  /[不未别別勿]|[没沒]有?(?:通过|通過|完成)|无需|無需|禁止|修改|返工|[后後再才](?:验收|驗收|完成|标|標)|\b(?:not|never|without|no)\b|n['’]t\b/i;

export function isAcceptanceAnswer(answer: string | string[]): boolean {
  const text = answerText(answer);
  return !isQuestionLikeAnswer(text) && !isHoldAnswer(text) && !NOT_ACCEPT_RE.test(text) && ACCEPT_RE.test(text);
}

// A local merge has no pull request to name its target, and design answers also say "merge"
// ("合并章节", "merge them into one helper"). So the text must be made of delivery words only.
const MERGE_VERB_RE = /合并|合入|(?<![a-z])merge(?![a-z])/i;
const WORKER_REF_RE = /ws\/[\w-]+|wrk_[\w-]+/g;
const DELIVERY_FILLER_RE = new RegExp(
  [
    // Ahead of the word "task", which would otherwise consume it and leave the number.
    'task-\\d+',
    '默认分支|主分支|主干|分支|交付物|交付|成果|改动|变更|代码|结果|本次|这次|这个|该|此|本地',
    '确认|同意|批准|接受|通过|验收|审查|审核|评审|验证|可以|可|请|直接|现在|立即|立刻|马上|执行|进行',
    '好的|好|是的|是否|能否|是|要|能|吗|么|呢|吧|了|啦|并且|并|且|已经|已|的|到|进|至|入|回|将|把|标记|完成|关闭|推荐|合并|合入',
    `\\b(?:${[
      'recommended|yes|yep|ok|okay|lgtm|sure|please|approved?|accept(?:ed)?|confirm(?:ed)?|verify|verified',
      'and|go|ahead|proceed|squash|locally|local|now|it|this|the|worker|task|branch|changes|work',
      'delivery|deliverables?|results?|into|to|default|main|master|mark(?:ed)?|as|done|close|ship',
      'review(?:ed)?|passed|ready|should|shall|we|i|can|you|do|merge',
    ].join('|')})\\b`,
  ].join('|'),
  'gi'
);
// Wording that names what gets delivered, so no other reading of "merge" is left.
const DELIVERY_TARGET_RE =
  /ws\/|wrk_|task-\d+|默认分支|主分支|主干|交付|成果|\b(?:main|master|delivery|deliverables?|default\s+branch)\b/i;
const DELIVERY_TOPIC_RE = /交付|验收|成果|ws\/|wrk_|\b(?:delivery|deliverables?|deliver|ship)\b/i;
const SEQUENCE_RE = /\bthen\b|然后|之后|(?<![优首原预事])先/i;

function isDeliveryWording(text: string, baseBranch?: string | null): boolean {
  let rest = text.replace(WORKER_REF_RE, ' ');
  if (baseBranch) rest = rest.split(baseBranch).join(' ');
  return /^[\s\p{P}\p{S}]*$/u.test(rest.replace(DELIVERY_FILLER_RE, ' '));
}

/**
 * Whether a bare "merge" answering this question can only mean delivering the branch. A delivery
 * word alone proves nothing ("这两条验收标准重复了"), so nothing else may be in the question.
 */
function asksAboutDelivery(question: string, baseBranch?: string | null): boolean {
  return (
    (MERGE_VERB_RE.test(question) || DELIVERY_TOPIC_RE.test(question)) && isDeliveryWording(question, baseBranch)
  );
}

function isDeliveryMergeAnswer(
  answer: string | string[],
  question: Question | undefined,
  baseBranch?: string | null
): boolean {
  const text = answerText(answer);
  if (!isMergeApprovalAnswer(text) || !MERGE_VERB_RE.test(text) || !isDeliveryWording(text, baseBranch)) {
    return false;
  }
  if (DELIVERY_TARGET_RE.test(text) || (baseBranch && text.includes(baseBranch))) return true;
  return question !== undefined && asksAboutDelivery(question.question, baseBranch);
}

export type BackendAction =
  | { kind: 'pr'; prNumbers: number[]; expectedRepo: string }
  | { kind: 'accept'; taskId: string }
  /** `workerId` is set when the card names the branch to merge. */
  | { kind: 'local_merge'; taskId: string; workerId?: string };

export interface BackendActionContext {
  state?: { githubProject: { owner?: string; repo?: string } };
  tasks: TaskRecord[];
  workers: WorkerRunMeta[];
  capabilities?: WorkspaceCapabilities;
}

/**
 * What the sidebar may do itself for these answers, or null to leave it to the Orchestrator.
 * Without a pull request, a task awaiting review is squash-merged locally (Git, no GitHub
 * remote) or accepted directly (no Git worktree).
 */
export function resolveBackendAction(
  set: PendingQuestionSet,
  answers: Answer[],
  { tasks, workers, capabilities, state }: BackendActionContext
): BackendAction | null {
  // Omitted context can name a PR or otherwise change the meaning of approval.
  const task = tasks.find((t) => t.id === set.taskId);
  if (task?.linksCompacted === true || set.questions.some(question => question.compacted === true)) return null;
  const approval = resolvePrApproval(set, answers);
  if (approval) {
    const project = state?.githubProject;
    const current = project?.owner && project.repo
      ? `${project.owner}/${project.repo}`
      : capabilities?.githubOrigin;
    if (current?.toLowerCase() !== approval.expectedRepo) return null;
    return { kind: 'pr', ...approval };
  }
  // An ambiguous PR approval must not fall through to local delivery.
  if (hasMergeAction(set)) return null;
  if (!capabilities || !normalizeQuestionAnswers(set, answers) || answers.some(a => isHoldAnswer(a.answer))) return null;
  if (extractMergeablePrNumbers(set, []).length || answers.some(a => findPrNumbers(answerText(a.answer)).length)) return null;
  if (capabilities.hasGitWorktree && capabilities.hasGitHubRemote) return null;
  const kind = capabilities.hasGitWorktree ? 'local_merge' : 'accept';

  if (!task || task.status !== 'in_review' || task.links.some((link) => 'pr_url' in link)) return null;
  const writers = workers.filter(
    (w) => w.taskId === task.id && w.role !== 'research' && w.role !== 'review'
  );
  if (writers.some((w) => w.status === 'running' || w.status === 'pending')) return null;
  if (!writers.some((w) => w.status === 'completed' && (kind === 'accept' || w.branchName))) return null;

  const texts = answers.map((a) => answerText(a.answer));
  const unclear = (text: string) =>
    SEQUENCE_RE.test(text) ||
    /只|仅|僅|\b(?:only|just)\b/i.test(text) ||
    (text.match(/(?:TASK|MILE)-\d+/gi) ?? []).some((id) => id.toUpperCase() !== task.id) ||
    (text.match(/#\d+/g) ?? []).some((ref) => ref !== `#${task.githubIssue?.number}`);
  if (texts.some(unclear)) return null;
  if (kind === 'accept') return texts.some(isAcceptanceAnswer) ? { kind, taskId: task.id } : null;

  const approved = answers.flatMap((a, i) =>
    isDeliveryMergeAnswer(a.answer, set.questions[i], capabilities.defaultBranch) ? [i] : []
  );
  if (approved.length === 0) return null;
  // Never from the question: it often names the rejected attempt, and a workerId skips the
  // server's uniqueness and newest-attempt checks.
  const refs = [...new Set(approved.flatMap((i) => texts[i].match(WORKER_REF_RE) ?? []))];
  if (refs.length === 0) return { kind, taskId: task.id };
  const named = new Set(
    refs.map((ref) => writers.find((w) => w.workerId === ref || w.branchName === ref)?.workerId)
  );
  const [workerId] = named;
  return named.size === 1 && workerId ? { kind, taskId: task.id, workerId } : null;
}

/** Answers the backend action does not cover, which still have to reach the Orchestrator. */
export function unhandledAnswers<T extends Answer>(
  action: BackendAction,
  set: PendingQuestionSet,
  answers: T[],
  capabilities?: WorkspaceCapabilities
): T[] {
  if (action.kind === 'pr' && hasMergeAction(set)) return [];
  return answers.filter((a, i) => {
    if (action.kind === 'accept') return !isAcceptanceAnswer(a.answer);
    if (action.kind === 'pr') return !isMergeApprovalAnswer(a.answer);
    return !isDeliveryMergeAnswer(a.answer, set.questions[i], capabilities?.defaultBranch);
  });
}

/**
 * PR numbers the sidebar may merge itself, or [] to leave the decision to the Orchestrator.
 * `answers` must be in the same order as `set.questions`.
 */
export function shouldRunBackendMerge(
  set: PendingQuestionSet,
  answers: Answer[],
  tasks: TaskRecord[]
): number[] {
  const task = tasks.find(t => t.id === set.taskId);
  const prUrls = set.prUrls ?? task?.links.flatMap(link => 'pr_url' in link ? [link.pr_url] : []);
  return approvedPrNumbers({ ...set, prUrls }, answers);
}

interface ParsedOption {
  raw: string;
  label: string;
  recommended: boolean;
  shortcut: number;
}

/** Splits an option into its label and the mark that recommends it. */
export function parseOption(raw: string, idx: number): ParsedOption {
  const recommended = /\s*\(Recommended\)\s*$/i.test(raw);
  const label = raw.replace(/\s*\(Recommended\)\s*$/i, '').trim();
  return { raw, label, recommended, shortcut: idx + 1 };
}
