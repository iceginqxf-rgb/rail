import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { normalizeQuestionAnswers } from '../question-answers.js';
import type { PendingQuestionSet, UiLanguagePreference, WorkerProvider } from '../types.js';
import type { SkillRoute } from './types.js';

/** Card IDs with this prefix are decided here and never reach pending-questions.json. */
const CARD_PREFIX = 'skill_';

const RequestSchema = z.object({
  version: z.literal(1),
  workspaceRoot: z.string().min(1),
  provider: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  /** Set for a skill inside the project. Its path is then relative to the checkout. */
  project: z.string().nullable(),
  path: z.string().min(1),
  chinese: z.boolean(),
  requestedAt: z.string(),
});
const DecisionSchema = RequestSchema.extend({ approved: z.boolean(), decidedAt: z.string() });
type ShareRequest = z.infer<typeof RequestSchema>;

export type SkillApproval = 'approved' | 'denied' | 'pending';

const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function read<T>(file: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null; // A missing or damaged record never counts as consent.
  }
}

function write(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/**
 * The user's consent to send a skill's name, description and path to a Worker
 * CLI. It covers exactly those values, so a changed description, a different
 * package of the same name or another CLI needs a new decision. Records live in
 * the private plugin data directory: neither repository files nor the tools the
 * Orchestrator can call are able to grant consent or list what awaits it.
 */
export class SkillApprovals {
  private readonly decisions: string;
  private readonly requests: string;

  constructor(pluginDataDir: string, private readonly workspaceRoot: string) {
    this.decisions = path.join(pluginDataDir, 'skill-approvals');
    this.requests = path.join(this.decisions, 'pending');
  }

  private decisionFile(r: ShareRequest): string {
    return path.join(this.decisions, digest(r.provider, r.name, r.description, r.project, r.path) + '.json');
  }

  private cardId(r: ShareRequest): string {
    return CARD_PREFIX + digest(r.workspaceRoot, this.decisionFile(r)).slice(0, 24);
  }

  private records<T>(dir: string, schema: z.ZodType<T>): Array<{ file: string; record: T }> {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* Nothing was ever requested. */ }
    return names.filter((name) => name.endsWith('.json')).flatMap((name) => {
      const file = path.join(dir, name);
      const record = read(file, schema);
      return record ? [{ file, record }] : [];
    });
  }

  private pending(): Array<{ file: string; record: ShareRequest }> {
    return this.records(this.requests, RequestSchema).filter(({ record }) =>
      record.workspaceRoot === this.workspaceRoot && !read(this.decisionFile(record), DecisionSchema));
  }

  /** Look up the decision for one route. With `ask`, queue a card if there is none yet. */
  check(
    route: SkillRoute, ask: boolean, { provider, worktreePath, taskTitle }: {
      provider: WorkerProvider; worktreePath: string; taskTitle: string;
    }
  ): SkillApproval {
    // Every Worker has its own checkout, so a project skill is identified by its place in it.
    const rel = path.relative(fs.realpathSync(worktreePath), route.path);
    const inProject = !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
    const request: ShareRequest = {
      version: 1,
      workspaceRoot: this.workspaceRoot,
      provider,
      name: route.name,
      description: route.description,
      project: inProject ? this.workspaceRoot : null,
      path: inProject ? rel : route.path,
      chinese: /\p{Script=Han}/u.test(taskTitle),
      requestedAt: new Date().toISOString(),
    };
    const decision = read(this.decisionFile(request), DecisionSchema);
    if (decision) return decision.approved ? 'approved' : 'denied';

    const file = path.join(this.requests, this.cardId(request) + '.json');
    if (!ask || read(file, RequestSchema)) return 'pending';
    // A card for an earlier description of this package would approve nothing.
    for (const { file: old, record } of this.pending()) {
      if (record.provider === provider && record.name === request.name &&
          record.project === request.project && record.path === request.path) fs.rmSync(old, { force: true });
    }
    write(file, request);
    return 'pending';
  }

  /** Inbox cards. Only for app-only results, since they hold what is awaiting consent. */
  cards(language: UiLanguagePreference = 'auto'): PendingQuestionSet[] {
    return this.pending()
      .filter(({ record }) => fs.existsSync(path.resolve(this.workspaceRoot, record.path)))
      .sort((a, b) => a.record.requestedAt.localeCompare(b.record.requestedAt))
      .map(({ record }) => this.card(record, language));
  }

  private card(r: ShareRequest, language: UiLanguagePreference): PendingQuestionSet {
    const zh = language === 'auto' ? r.chinese : language.startsWith('zh');
    // The sidebar reports the header and the answer to the main conversation, and
    // preselects the first option. Keep skill details in the context, and refusal first.
    const question = zh ? {
      header: '技能共享',
      question: `是否允许把这个技能的名称、简介和路径发给 ${r.provider} Worker 的模型？`,
      context: `名称：${r.name}\n简介：${r.description}\n路径：${r.path}` +
        (r.project ? '（项目内，发送时为 Worker 工作目录下的完整路径）' : '') +
        '\n允许后，匹配的任务会自动附上这三项，Worker 可按需读取技能文件。简介或路径变化时会重新询问。',
      options: ['不共享', '允许共享'],
    } : {
      header: 'Skill sharing',
      question: `Allow this skill's name, description and path to be sent to the model of ${r.provider} Workers?`,
      context: `Name: ${r.name}\nDescription: ${r.description}\nPath: ${r.path}` +
        (r.project ? ' (in this project, sent as the full path in the Worker checkout)' : '') +
        '\nOnce allowed, matching tasks include these three values and the Worker may read the skill files. ' +
        'You are asked again if the description or path changes.',
      options: ['Do not share', 'Allow sharing'],
    };
    return {
      id: this.cardId(r), owner: 'orchestrator', threadId: null, taskId: null, status: 'pending',
      questions: [question], createdAt: r.requestedAt, resolvedAt: null,
    };
  }

  static isCard(id: string): boolean {
    return id.startsWith(CARD_PREFIX);
  }

  answer(
    id: string, answers: NonNullable<PendingQuestionSet['answers']>, language: UiLanguagePreference = 'auto'
  ): PendingQuestionSet {
    const found = this.pending().find(({ record }) => this.cardId(record) === id);
    if (!found) throw new Error(`Question set ${id} not found`);
    const card = this.card(found.record, language);
    const normalized = normalizeQuestionAnswers(card, answers);
    const answer = normalized?.[0].answer;
    const choice = card.questions[0].options.indexOf(Array.isArray(answer) ? answer[0] : answer ?? '');
    // Free text is neither consent nor a refusal.
    if (!normalized || choice === -1) throw new Error(`Choose one of: ${card.questions[0].options.join(' / ')}`);
    const decidedAt = new Date().toISOString();
    write(this.decisionFile(found.record), { ...found.record, approved: choice === 1, decidedAt });
    fs.rmSync(found.file, { force: true });
    return { ...card, status: 'answered', answers: normalized, resolvedAt: decidedAt };
  }

  /** Forget decisions for this name, so that the skill is private until the user is asked again. */
  reset(name: string): void {
    for (const { file, record } of this.records(this.decisions, DecisionSchema)) {
      if (record.name === name && (record.project === null || record.project === this.workspaceRoot)) fs.rmSync(file);
    }
  }
}
