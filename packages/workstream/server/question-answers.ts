import type { PendingQuestionSet } from './types.js';

type Answers = NonNullable<PendingQuestionSet['answers']>;

/** Validate the original selection before deduplication. Only a persisted multi-select
 * question permits several choices. A scalar can also be a free-form reply. */
export function normalizeQuestionAnswers(
  set: Pick<PendingQuestionSet, 'questions'>,
  answers: Answers
): Answers | null {
  if (answers.length !== set.questions.length) return null;
  const normalized: Answers = [];
  for (const [i, question] of set.questions.entries()) {
    const entry = answers[i];
    if (!entry || entry.header !== question.header || entry.question !== question.question) return null;
    const { answer } = entry;
    if (Array.isArray(answer)) {
      if (!answer.length || (question.multiSelect !== true && answer.length !== 1)) return null;
      if (answer.some(choice => !choice.trim() || !question.options.includes(choice))) return null;
      normalized.push({ ...entry, answer: [...new Set(answer)] });
    } else {
      if (!answer.trim()) return null;
      normalized.push(entry);
    }
  }
  return normalized;
}
