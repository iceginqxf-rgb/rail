import { normalizeQuestionAnswers } from '../question-answers.js';
import type { PendingQuestionSet } from '../types.js';

type Card = Pick<PendingQuestionSet, 'questions' | 'prUrls'>;
type Answer = NonNullable<PendingQuestionSet['answers']>[number];

const DECLINE_RE =
  /暂缓|暂停|挂起|搁置|推迟|否决|反对|不同意|不批准|不通过|不要|取消|拒绝|跳过|稍后|先等|先审查|hold|defer|reject|decline|pause|postpone|suspend|skip|cancel|wait|don't|later/i;
// Refusals that contain the approval word itself ("不合并", "do not merge").
const NEGATED_MERGE_RE =
  /[暂先]不|(?<!分)[不别勿][^，。；,.;!?！？]{0,4}(?:合并|合入)|无需|禁止|don’t|\bdo\s+not\b|\b(?:not|never|without)\s+merg|\bnot\s+yet\b|^\s*no\b/i;
// Conditional or partial approvals need judgment, so they are not for the backend.
const CONDITIONAL_RE =
  /[后再才](?:合并|合入)|合并前|但|除|如果|冲突|\b(?:if|unless|except|but|after|once|until|before|when)\b|\bthen\b[^.;!?]{0,30}\bmerg|conflict/i;
// The lookbehind keeps "emergency" from counting as "merge".
const APPROVE_RE = /合并|合入|(?<![a-z])merge/i;
const EXCLUSIVE_RE = /仅|只|\b(?:only|just)\b/i;

// For interpretation only. Keep question marks and use the raw choice for
// persisted option membership and storage.
function normalizeReply(raw: string): string {
  const edges = /^[\s。.!！，,；;]+|[\s。.!！，,；;]+$/g;
  return raw.replace(edges, '').replace(/[(（](?:Recommended|推荐)[)）]$/i, '').replace(edges, '');
}

export function answerText(answer: string | string[]): string {
  return Array.isArray(answer) ? answer.map(normalizeReply).join('\n') : normalizeReply(answer);
}

function hasHoldWording(text: string): boolean {
  return DECLINE_RE.test(text) || NEGATED_MERGE_RE.test(text) || CONDITIONAL_RE.test(text);
}

// These markers apply only to replies. In particular, "分别合并" is affirmative.
export function isHoldAnswer(answer: string | string[]): boolean {
  if (Array.isArray(answer)) return answer.some(isHoldAnswer);
  const text = normalizeReply(answer);
  return hasHoldWording(text) ||
    /不|勿|(?<!分)别|等|停止|延后|^\s*否\s*$|\b(?:no|not|never|deny|disapprove|stop)\b/i.test(text);
}

// Check the raw answer before removing punctuation or interpreting a merge verb.
// The same words in the stored question are expected and must remain parseable.
const QUESTION_OR_HESITATION =
  /[?？吗嗎呢么麼]|是否|能否|能不能|可不可以|要不要|行不行|可否|是不是|好不好|应该不应该|不确定|也许|或许|可能|^\s*(?:can|could|should|would|is|are|do|does|will|may)\s|\b(?:maybe|perhaps|unsure|not sure)\b/im;

export function isQuestionLikeAnswer(text: string): boolean {
  return QUESTION_OR_HESITATION.test(text);
}

export function isMergeApprovalAnswer(answer: string | string[]): boolean {
  const choices = Array.isArray(answer) ? answer : [answer];
  return choices.length > 0 && choices.every(choice => {
    const text = normalizeReply(choice);
    return !isQuestionLikeAnswer(text) && !isHoldAnswer(text) && APPROVE_RE.test(text);
  });
}

// Accept only canonical GitHub PR links and explicit owner/repo#N references.
// In particular, a /pull/N path on another host cannot authorize a GitHub merge.
const PR_REFERENCE = /(?<![\w./@-])(?:https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/|([\w-]+\/[\w.-]+)#)(\d+)(?![\w-])/gi;

function prReferences(text: string) {
  return Array.from(text.matchAll(PR_REFERENCE), (match) => ({
    repo: (match[1] ?? match[2]).toLowerCase(),
    number: Number(match[3]),
  }));
}

// Parse the entire object of a merge verb. A mention anywhere else is never an
// additional target. Reject leftover prose instead of guessing where a list ends.
function targetList(text: string): number[] | null {
  const numbers: number[] = [];
  let rest = text.trim();
  while (rest) {
    const item = /^(?:(?:PRs?|pull\s+requests?)\s*[:：]?\s*)?(?:https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/|[\w-]+\/[\w.-]+#|#)(\d+)/i.exec(rest);
    if (!item) return null;
    const n = Number(item[1]);
    if (!Number.isSafeInteger(n) || n < 1) return null;
    numbers.push(n);
    rest = rest.slice(item[0].length).trim();
    if (!rest) break;
    const separator = /^(?:和|与|及|、|，|,\s*(?:and\b)?|&|and\b)\s*/i.exec(rest);
    if (!separator) return null;
    rest = rest.slice(separator[0].length);
    if (!rest) return null;
    // Commas also separate clauses. Require a conjunction before another
    // qualified reference, e.g. "Merge org/r#7 and org/r#8".
    if (/^[,，]$/.test(separator[0].trim()) && !/^(?:#|PRs?\s*#)/i.test(rest)) return null;
  }
  return numbers;
}

// [] means an unqualified merge request. null means unclear or unrelated wording.
export function mergeClause(raw: string, source: 'question' | 'answer'): number[] | null {
  const text = source === 'answer' ? normalizeReply(raw)
    : raw.trim().replace(/[？?！!.。]+$/, '').replace(/\s*[(（](?:Recommended|推荐)[)）]$/i, '').trim();
  if (source === 'answer' && isQuestionLikeAnswer(text)) return null;
  if (source === 'answer' ? isHoldAnswer(text) : hasHoldWording(text)) return null;
  const verb = source === 'answer'
    ? /^(?:(?:可以|请|确认|同意|全部|仅|只要?)\s*|(?:please|only|just)\s+)?(?:合并|合入|merge\b)\s*(?:(?:only|just|the|both)\s+)?/i
    : /^(?:(?:是否|能否|可以|请|确认|同意|全部|仅|只)\s*|(?:please|should we|can we|only)\s+)?(?:合并|合入|merge\b)\s*(?:(?:the|both)\s+)?/i;
  const direct = verb.exec(text);
  if (direct) {
    const rest = text.slice(direct[0].length).replace(/\s*\bnow$/i, '');
    const targets = source === 'question' ? rest.replace(/[吗呢]$/, '') : rest;
    if (!targets && EXCLUSIVE_RE.test(text)) return null;
    return targetList(targets);
  }
  const before = source === 'answer'
    ? /^(.+?)\s*(?:可以)?\s*(?:合并|合入)$/.exec(text)
    : /^(.+?)\s*(?:可以|是否|能否)?\s*(?:合并|合入)(?:了吗|吗)?$/.exec(text);
  if (before) {
    const targets = targetList(before[1]);
    if (targets?.length) return targets;
  }
  if (source !== 'question') return null;
  // A separate background clause can precede an explicit question. Never
  // use its references, or split a second merge instruction off the first.
  const boundary = /[，,。；;\n]\s*(?=是否合[并入]|能否合[并入]|should we merge\b|can we merge\b)/i.exec(text);
  if (!boundary || APPROVE_RE.test(text.slice(0, boundary.index))) return null;
  const request = text.slice(boundary.index + boundary[0].length);
  const prefix = verb.exec(request);
  if (!prefix) return null;
  const targets = targetList(request.slice(prefix[0].length));
  // Only a standalone request can refer implicitly to a task link.
  if (!targets?.length && text.slice(0, boundary.index).trim() !== '验收通过') return null;
  return targets;
}

// Only used to reject ambiguous fallback links, never to grant approval.
function mentionedNumbers(text: string): number[] {
  const reference = /(?:[#＃]|\/pull\/|\b(?:PRs?|pull\s+requests?)\s*[:：]?)\s*(\d+)/gi;
  return Array.from(text.matchAll(reference), m => Number(m[1]));
}

type Selection = { numbers: number[]; sources: string[]; exclusive: boolean };

/** Keep each selected answer's evidence separate until every target is verified.
 * A second approval for the same number cannot repair an ambiguous first one. */
function approvedSelections(set: Card, answers: Answer[]): Selection[] {
  const normalized = normalizeQuestionAnswers(set, answers);
  // Every reply must express approval and parse to a concrete scope below.
  // A confirmation or unrelated question cannot be silently skipped.
  if (!normalized?.length || !normalized.every(({ answer }) => isMergeApprovalAnswer(answer))) return [];

  const picked: Selection[] = [];
  for (const [i, q] of set.questions.entries()) {
    const { answer } = normalized[i];
    const choices = Array.isArray(answer) ? answer : [answer];
    const asked = mergeClause(q.question, 'question');
    // A free-form reply to a multi-select question cannot introduce new choices.
    if (q.multiSelect === true && choices.some(choice => !q.options.includes(choice))) return [];
    for (const choice of choices) {
      const selected = mergeClause(choice, 'answer');
      if (!selected) return [];
      let numbers: number[];
      if (selected.length) {
        // Custom answers may narrow a question. Only an actual numbered
        // option may supply the scope when the question doesn't name a PR.
        if (asked?.length) {
          if (selected.some(n => !asked.includes(n))) return [];
        } else if (!q.options.includes(choice) || /#\d+|\/pull\/\d+/i.test(q.question) || hasHoldWording(q.question)) {
          return [];
        }
        numbers = selected;
      } else if (asked?.length) {
        if (choices.length > 1) return [];
        numbers = asked;
      } else {
        // A bare approval can use one frozen task link, never a batch of links.
        if (!asked || set.questions.length !== 1 || set.prUrls?.length !== 1) return [];
        const linked = targetList(set.prUrls[0]);
        if (linked?.length !== 1) return [];
        if ([q.question, q.context, choice].some(text => mentionedNumbers(text).some(n => n !== linked[0]))) return [];
        if ([q.header, q.detailedContext ?? '', ...q.options].some(text => mentionedNumbers(text).length)) return [];
        numbers = linked;
      }
      const text = normalizeReply(choice);
      picked.push({ numbers, sources: [text, q.question, q.context], exclusive: EXCLUSIVE_RE.test(text) });
    }
  }
  const all = new Set(picked.flatMap(p => p.numbers));
  for (const { exclusive, numbers } of picked) {
    if (!exclusive) continue;
    const allowed = new Set(numbers);
    for (const n of all) if (!allowed.has(n)) return [];
  }
  return picked;
}

/** A single explicit action opts the entire card out of prose interpretation. */
export function hasMergeAction(set: Card): boolean {
  return set.questions.some(q => q.mergeAction !== undefined);
}

function structuredApproval(set: Card, answers: Answer[]) {
  const normalized = normalizeQuestionAnswers(set, answers);
  if (!normalized) return null;
  const numbers = new Set<number>();
  let expectedRepo: string | undefined;
  for (const [i, q] of set.questions.entries()) {
    const action = q.mergeAction;
    const { answer, custom } = normalized[i];
    if (!action || q.multiSelect || custom || typeof action.repo !== 'string') return null;
    const { optionIndex, prNumbers } = action;
    const choice = Array.isArray(answer) ? answer[0] : answer;
    // Replies carry labels. A repeated approval label cannot identify a unique option.
    if (!Number.isInteger(optionIndex) || q.options[optionIndex] !== choice ||
        q.options.indexOf(choice) !== q.options.lastIndexOf(choice)) return null;
    const repo = action.repo.toLowerCase();
    expectedRepo ??= repo;
    if (repo !== expectedRepo || !Array.isArray(prNumbers) || !prNumbers.length || prNumbers.length > 20 ||
        new Set(prNumbers).size !== prNumbers.length) return null;
    for (const n of prNumbers) {
      if (!Number.isSafeInteger(n) || n <= 0) return null;
      numbers.add(n);
    }
  }
  return expectedRepo ? { expectedRepo, prNumbers: [...numbers] } : null;
}

/** Number-only scope for display and tests. Dispatch requires resolvePrApproval. */
export function approvedPrNumbers(set: Card, answers: Answer[]): number[] {
  if (hasMergeAction(set)) return structuredApproval(set, answers)?.prNumbers ?? [];
  return [...new Set(approvedSelections(set, answers).flatMap(p => p.numbers))];
}

export function resolvePrApproval(set: Card, answers: Answer[]) {
  if (hasMergeAction(set)) return structuredApproval(set, answers);
  const approved = approvedSelections(set, answers);
  const prNumbers = new Set<number>();
  let expectedRepo: string | undefined;
  for (const { numbers, sources } of approved) {
    const evidence = [...sources, ...(set.prUrls ?? [])];
    // An unrecognized URL must not inherit identity from a same-number task link.
    for (const text of evidence) {
      const unknown = text.replace(PR_REFERENCE, '');
      if (Array.from(unknown.matchAll(/\/pull\/(\d+)/gi)).some(m => numbers.includes(Number(m[1])))) return null;
    }
    const refs = evidence.flatMap(prReferences);
    for (const number of numbers) {
      const matches = refs.filter(ref => ref.number === number);
      if (!matches.length) return null;
      expectedRepo ??= matches[0].repo;
      if (matches.some(ref => ref.repo !== expectedRepo)) return null;
      prNumbers.add(number);
    }
  }
  return expectedRepo ? { expectedRepo, prNumbers: [...prNumbers] } : null;
}

/** Require the exact approved sequence before recording answers or touching GitHub. */
export function approvalRepository(set: Card, numbers: number[], answers: Answer[] = []): string | null {
  const approval = resolvePrApproval(set, answers);
  if (!approval || approval.prNumbers.length !== numbers.length) return null;
  return numbers.every((n, i) => n === approval.prNumbers[i]) ? approval.expectedRepo : null;
}
