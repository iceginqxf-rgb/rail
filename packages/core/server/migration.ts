import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-dir.js';
import { renumberTasks } from './renumber.js';
import { GITHUB_TO_STATUS, isStandardStatus, type StandardStatus } from './task-status.js';
import type { TaskRecord, WorkspaceManifest } from './types.js';
import {
  DEFAULT_STREAM_ID,
  assertNoBusyWorkersForLayoutChange,
  copyWorkspaceDataForBackup,
  createBackupDir,
  detectWorkspaceRepos,
  ensureWorkstreamGitExcluded,
  flatPayloadEntries,
  manifestPathFor,
  readWorkspaceManifest,
  restoreWorkspaceDataBackup,
  rewriteMovedStreamPaths,
  streamDirFor,
  upgradeFlatLayoutToMultiStream,
  workspaceDataDir,
} from './workstreams.js';

export interface MigrationOptions {
  dryRun?: boolean;
  streamName?: string;
}

export interface TaskRename {
  from: string;
  to: string;
}

export interface MigrationResult {
  success: boolean;
  alreadyMigrated: boolean;
  dryRun: boolean;
  backupDir: string | null;
  streamId: string;
  streamDir: string;
  manifestPath: string;
  manifest: WorkspaceManifest | null;
  migratedEntries: string[];
  taskMapping: TaskRename[];
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeBoardStatus(value: unknown): StandardStatus | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (isStandardStatus(lower)) return lower;
  const slug = lower.replace(/[\s-]+/g, '_');
  if (isStandardStatus(slug)) return slug;
  return GITHUB_TO_STATUS.get(lower) ?? GITHUB_TO_STATUS.get(slug) ?? null;
}

function normalizeTaskStage(stage: unknown, status: unknown): string | null {
  if (stage === null || stage === undefined) return null;
  if (typeof stage !== 'string') return null;
  const raw = stage.trim();
  if (!raw) return null;
  const mapped = normalizeBoardStatus(raw);
  if (mapped) return mapped;
  if (raw.startsWith('gh:')) return normalizeBoardStatus(status) ?? 'todo';
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(raw) ? raw : null;
}

function cleanTask(raw: TaskRecord): TaskRecord {
  const next = { ...raw, taskSource: 'native' } as unknown as TaskRecord & Record<string, unknown>;
  delete next.projectItemId;
  delete next.githubStatusPending;
  delete next.githubStatusOptionId;
  delete next.githubStatusRestore;
  delete next.githubAutoDone;
  delete next.githubStatusInferred;

  const status = typeof next.status === 'string' && isStandardStatus(next.status)
    ? next.status
    : null;
  const stage = normalizeTaskStage(next.stage, next.status);
  next.stage = stage;
  if (!status) {
    next.status = (stage && isStandardStatus(stage) ? stage : 'todo') as TaskRecord['status'];
  }

  if (next.githubIssue && typeof next.githubIssue === 'object') {
    const issue = { ...next.githubIssue } as Record<string, unknown>;
    delete issue.projectItemId;
    delete issue.lastSyncedAt;
    delete issue.nodeId;
    next.githubIssue = {
      owner: String(issue.owner ?? ''),
      repo: String(issue.repo ?? ''),
      number: Number(issue.number ?? 0),
      url: String(issue.url ?? ''),
    };
  }
  if (!Array.isArray(next.links)) next.links = [];
  return next;
}

function readValidTasks(tasksDir: string): TaskRecord[] {
  if (!fs.existsSync(tasksDir)) return [];
  const tasks: TaskRecord[] = [];
  for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(tasksDir, entry.name, 'task.json');
    if (!fs.existsSync(file)) continue;
    let parsed: TaskRecord;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskRecord;
    } catch (error) {
      throw new Error(
        `Cannot migrate unreadable task ${entry.name}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Cannot migrate invalid task record ${entry.name}`);
    }
    parsed.id = typeof parsed.id === 'string' && parsed.id ? parsed.id : entry.name;
    tasks.push(parsed);
  }
  return tasks;
}

function planTaskRenames(tasks: TaskRecord[]): TaskRename[] {
  const sorted = [...tasks].sort((a, b) => {
    const created = String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''));
    return created || a.id.localeCompare(b.id);
  });
  let taskNumber = 0;
  return sorted.map((task) => {
    // MILE-N is an independent local milestone ID; layout upgrades must keep it intact.
    if (/^MILE-\d+$/i.test(task.id)) return { from: task.id, to: task.id };
    taskNumber += 1;
    return { from: task.id, to: `TASK-${taskNumber}` };
  });
}

export function updatePlanHeading(
  file: string,
  from: string,
  to: string,
  options: { caseInsensitive?: boolean } = {}
): void {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = options.caseInsensitive ? 'mi' : 'm';
  const next = text.replace(new RegExp(`^(#\\s+)${escaped}(?![\\w-])`, flags), `$1${to}`);
  if (next !== text) fs.writeFileSync(file, next, 'utf8');
}

export function tokenReplacer(
  mapping: ReadonlyArray<TaskRename>,
  options: { caseInsensitive?: boolean } = {}
): (value: string) => string {
  const changed = mapping.filter((entry) => entry.from !== entry.to).sort((a, b) => b.from.length - a.from.length);
  if (!changed.length) return (value) => value;
  const lookup = new Map(changed.map((entry) => [
    options.caseInsensitive ? entry.from.toLowerCase() : entry.from,
    entry.to,
  ]));
  const pattern = new RegExp(`(?<![A-Za-z0-9_/-])(?:${changed
    .map((entry) => entry.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![A-Za-z0-9_/-])`, options.caseInsensitive ? 'gi' : 'g');
  const replaceMatch = (match: string) => lookup.get(
    options.caseInsensitive ? match.toLowerCase() : match
  ) ?? match;
  const replaceSegment = (value: string) => value.replace(pattern, replaceMatch);
  const urlPattern = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>'"]+/gi;
  return (value) => {
    let output = '';
    let cursor = 0;
    for (const match of value.matchAll(urlPattern)) {
      const index = match.index ?? 0;
      if (index > cursor) output += replaceSegment(value.slice(cursor, index));
      output += match[0];
      cursor = index + match[0].length;
    }
    if (cursor < value.length) output += replaceSegment(value.slice(cursor));
    return output;
  };
}

function replaceQuestionText(value: unknown, replace: (text: string) => string): unknown {
  if (!Array.isArray(value)) return value;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const question = entry as Record<string, unknown>;
    for (const key of ['header', 'question', 'context', 'detailedContext']) {
      if (typeof question[key] === 'string') question[key] = replace(question[key] as string);
    }
    if (Array.isArray(question.options)) {
      question.options = question.options.map((option) => typeof option === 'string' ? replace(option) : option);
    }
  }
  return value;
}

function replaceAnswerText(value: unknown, replace: (text: string) => string): unknown {
  if (!Array.isArray(value)) return value;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const answer = entry as Record<string, unknown>;
    for (const key of ['header', 'question']) {
      if (typeof answer[key] === 'string') answer[key] = replace(answer[key] as string);
    }
    if (typeof answer.answer === 'string') answer.answer = replace(answer.answer);
    else if (Array.isArray(answer.answer)) {
      answer.answer = answer.answer.map((item) => typeof item === 'string' ? replace(item) : item);
    }
  }
  return value;
}

function replaceLedgerText(ledger: unknown, replace: (text: string) => string): unknown {
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return ledger;
  const record = ledger as Record<string, unknown>;
  if (typeof record.current === 'string') record.current = replace(record.current);
  if (Array.isArray(record.history)) {
    for (const entry of record.history) {
      if (entry && typeof entry === 'object' && typeof (entry as { text?: unknown }).text === 'string') {
        (entry as { text: string }).text = replace((entry as { text: string }).text);
      }
    }
  }
  return record;
}

function updateJsonTextFile(
  file: string,
  replace: (text: string) => string,
  mutate: (parsed: unknown, replace: (text: string) => string) => unknown
): void {
  if (!fs.existsSync(file)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Leave unreadable artifacts untouched; critical records are validated later.
    return;
  }
  const before = JSON.stringify(parsed);
  const next = mutate(parsed, replace);
  if (JSON.stringify(next) !== before) {
    // Migration writes are critical: a failure must reach the caller for rollback.
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
  }
}

function updateJsonlThreadText(file: string, replace: (text: string) => string): void {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let changed = false;
  const next = lines.map((line) => {
    if (!line.trim()) return line;
    try {
      const parsed = JSON.parse(line) as { text?: unknown };
      if (typeof parsed.text !== 'string') return line;
      const updated = replace(parsed.text);
      if (updated === parsed.text) return line;
      changed = true;
      return JSON.stringify({ ...parsed, text: updated });
    } catch {
      return line;
    }
  });
  if (changed) fs.writeFileSync(file, next.join('\n'), 'utf8');
}

/** Human prose that renumberTasks does not rewrite on its own. */
export function replaceTextReferences(
  streamDir: string,
  mapping: ReadonlyArray<TaskRename>,
  options: { preserveTaskSource?: boolean; caseInsensitive?: boolean } = {}
): void {
  const replace = tokenReplacer(mapping, options);
  const ledgerDir = path.join(streamDir, 'ledger');
  if (fs.existsSync(ledgerDir)) {
    for (const entry of fs.readdirSync(ledgerDir)) {
      if (!/\.jsonl?$/.test(entry)) continue;
      const file = path.join(ledgerDir, entry);
      if (entry.endsWith('.jsonl')) {
        const lines = fs.readFileSync(file, 'utf8').split('\n').map((line) => {
          if (!line.trim()) return line;
          try {
            const parsed = JSON.parse(line) as { text?: unknown; current?: unknown };
            if (typeof parsed.text === 'string') parsed.text = replace(parsed.text);
            if (typeof parsed.current === 'string') parsed.current = replace(parsed.current);
            return JSON.stringify(parsed);
          } catch {
            return line;
          }
        });
        fs.writeFileSync(file, lines.join('\n'), 'utf8');
      } else {
        updateJsonTextFile(file, replace, (parsed, replaceText) => replaceLedgerText(parsed, replaceText));
      }
    }
  }
  updateJsonTextFile(path.join(streamDir, 'ledger.json'), replace,
    (parsed, replaceText) => replaceLedgerText(parsed, replaceText));
  updateJsonlThreadText(path.join(streamDir, 'threads.jsonl'), replace);

  updateJsonTextFile(path.join(streamDir, 'pending-questions.json'), replace, (parsed) => {
    if (!Array.isArray(parsed)) return parsed;
    for (const item of parsed as Array<Record<string, unknown>>) {
      if (!item || typeof item !== 'object') continue;
      if (item.questions !== undefined) item.questions = replaceQuestionText(item.questions, replace);
      if (item.answers !== undefined) item.answers = replaceAnswerText(item.answers, replace);
    }
    return parsed;
  });
  for (const name of ['attention-requests.json', 'attention.json']) {
    updateJsonTextFile(path.join(streamDir, name), replace, (parsed) => {
      if (!Array.isArray(parsed)) return parsed;
      for (const item of parsed as Array<Record<string, unknown>>) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.note === 'string') item.note = replace(item.note);
      }
      return parsed;
    });
  }
  const runsDir = path.join(streamDir, 'runs');
  if (fs.existsSync(runsDir) && !options.preserveTaskSource) {
    for (const entry of fs.readdirSync(runsDir)) {
      updateJsonTextFile(path.join(runsDir, entry, 'meta.json'), replace, (parsed) => {
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
        const record = parsed as Record<string, unknown>;
        record.taskSource = 'native';
        return record;
      });
    }
  }
}

function manifestExistsAndClean(workspaceRoot: string): boolean {
  return fs.existsSync(manifestPathFor(workspaceRoot));
}

function validateMigratedStream(streamDir: string): void {
  const tasksDir = path.join(streamDir, 'tasks');
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir)) {
      const file = path.join(tasksDir, entry, 'task.json');
      if (!fs.existsSync(file)) continue;
      const task = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskRecord;
      if (task.taskSource !== 'native') {
        throw new Error(`Migration validation failed: task ${entry} has taskSource ${String(task.taskSource)}.`);
      }
      if (task.id !== entry) {
        throw new Error(`Migration validation failed: task ${entry} contains mismatched id ${String(task.id)}.`);
      }
    }
  }
  const runsDir = path.join(streamDir, 'runs');
  if (!fs.existsSync(runsDir)) return;
  const oldDataDir = path.dirname(path.dirname(streamDir));
  const oldHandoffsPrefix = `${path.join(oldDataDir, 'handoffs')}${path.sep}`;
  for (const entry of fs.readdirSync(runsDir)) {
    const file = path.join(runsDir, entry, 'meta.json');
    if (!fs.existsSync(file)) continue;
    const meta = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (meta.taskSource !== 'native') {
      throw new Error(`Migration validation failed: worker ${entry} retained taskSource ${String(meta.taskSource)}.`);
    }
    if (typeof meta.taskId !== 'string' || !fs.existsSync(path.join(tasksDir, meta.taskId, 'task.json'))) {
      throw new Error(`Migration validation failed: worker ${entry} references missing task ${String(meta.taskId)}.`);
    }
    if (typeof meta.handoffPath === 'string' && meta.handoffPath) {
      if (meta.handoffPath.startsWith(oldHandoffsPrefix)) {
        throw new Error(`Migration validation failed: worker ${entry} still references the flat handoff path.`);
      }
      if (!fs.existsSync(meta.handoffPath)) {
        throw new Error(`Migration validation failed: worker ${entry} references missing handoff ${meta.handoffPath}.`);
      }
    }
  }
}

/**
 * Upgrade an older flat `.workstream/` project to the multi-stream layout.
 * Task IDs are renumbered TASK-1..N by createdAt while GitHub Issue and PR
 * links stay attached; a full read-only backup is written first.
 */
export function migrateWorkspaceToMultiStream(
  workspaceRoot: string,
  options: MigrationOptions = {}
): MigrationResult {
  const root = path.resolve(workspaceRoot);
  const dataDir = workspaceDataDir(root);
  const manifestPath = manifestPathFor(root);
  const existingManifest = readWorkspaceManifest(root);
  const pendingFlat = flatPayloadEntries(root);

  if (manifestExistsAndClean(root) && existingManifest) {
    if (pendingFlat.length === 0) {
      return {
        success: true,
        alreadyMigrated: true,
        dryRun: options.dryRun === true,
        backupDir: null,
        streamId: existingManifest.activeWorkstreamId || DEFAULT_STREAM_ID,
        streamDir: streamDirFor(root, existingManifest.activeWorkstreamId || DEFAULT_STREAM_ID),
        manifestPath,
        manifest: existingManifest,
        migratedEntries: [],
        taskMapping: [],
      };
    }
    throw new Error(
      `Workspace already has ${DATA_DIR}/workstreams.json but still contains flat entries: ${pendingFlat.join(', ')}. ` +
        'Refusing to merge automatically so no data is lost.'
    );
  }

  const tasksDir = path.join(dataDir, 'tasks');
  const streamId = DEFAULT_STREAM_ID;
  const streamDir = streamDirFor(root, streamId);

  if (options.dryRun) {
    const originalTasks = readValidTasks(tasksDir);
    const mapping = planTaskRenames(originalTasks);
    const flatState = (() => {
      try {
        const file = path.join(dataDir, 'state.json');
        return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> : {};
      } catch {
        return {};
      }
    })();
    const timestamp = nowIso();
    const previewManifest: WorkspaceManifest = {
      schemaVersion: 2,
      name: typeof flatState.title === 'string' ? flatState.title : path.basename(root),
      repos: detectWorkspaceRepos(root),
      activeWorkstreamId: streamId,
      streams: [{
        id: streamId,
        name: options.streamName?.trim() || (typeof flatState.title === 'string' && flatState.title.trim()) || path.basename(root),
        createdAt: typeof flatState.createdAt === 'string' ? flatState.createdAt : timestamp,
        updatedAt: timestamp,
      }],
    };
    return {
      success: true,
      alreadyMigrated: false,
      dryRun: true,
      backupDir: null,
      streamId,
      streamDir,
      manifestPath,
      manifest: previewManifest,
      migratedEntries: pendingFlat,
      taskMapping: mapping,
    };
  }

  assertNoBusyWorkersForLayoutChange(root);
  fs.mkdirSync(dataDir, { recursive: true });
  const backupDir = createBackupDir(root, 'pre-v2-single-mode');
  copyWorkspaceDataForBackup(root, backupDir);

  try {
    const originalTasks = readValidTasks(tasksDir);
    const mapping = planTaskRenames(originalTasks);
    const byOldId = new Map(originalTasks.map((task) => [task.id, task]));
    ensureWorkstreamGitExcluded(root);
    const upgraded = upgradeFlatLayoutToMultiStream(root, {
      streamName: options.streamName,
      backupDir,
      cleanState: (state) => {
        delete state.githubProject;
        delete state.rail;
        state.taskSource = 'native';
        state.workspaceRoot = root;
        state.workstreamDir = streamDir;
      },
    });

    const streamTasksDir = path.join(streamDir, 'tasks');
    for (const entry of mapping) {
      const original = byOldId.get(entry.from)!;
      const cleaned = cleanTask({ ...original, id: entry.from });
      const taskFile = path.join(streamTasksDir, entry.from, 'task.json');
      fs.mkdirSync(path.dirname(taskFile), { recursive: true });
      fs.writeFileSync(taskFile, JSON.stringify(cleaned, null, 2) + '\n', 'utf8');
      if (entry.from !== entry.to) {
        updatePlanHeading(path.join(streamTasksDir, entry.from, 'plan.md'), entry.from, entry.to);
      }
    }

    const taskMapping = mapping.filter((entry) => entry.from !== entry.to);
    rewriteMovedStreamPaths(streamDir);
    replaceTextReferences(streamDir, taskMapping);
    if (taskMapping.length > 0) {
      const ids = new Map(taskMapping.map((entry) => [entry.from, entry.to]));
      renumberTasks(streamDir, ids, { absoluteTaskPaths: true });
    }
    validateMigratedStream(streamDir);
    const manifest = readWorkspaceManifest(root) ?? upgraded.manifest;
    return {
      success: true,
      alreadyMigrated: false,
      dryRun: false,
      backupDir,
      streamId,
      streamDir,
      manifestPath,
      manifest,
      migratedEntries: upgraded.moved,
      taskMapping,
    };
  } catch (error) {
    restoreWorkspaceDataBackup(root, backupDir);
    throw error;
  }
}

export const migrationCliUsage = [
  'Usage: migrate-workspace [--dry-run] [--stream-name <name>] <workspaceRoot>',
  '',
  'Upgrades a flat .workstream/ folder to .workstream/streams/ws_default/ + workstreams.json.',
].join('\n');
