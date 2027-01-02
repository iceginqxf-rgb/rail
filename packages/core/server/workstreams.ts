import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-dir.js';
import { parseGitHubRemote } from './github/remote-url.js';
import type { WorkspaceCapabilities, WorkspaceManifest, WorkspaceRepo } from './types.js';
import { detectWorkspaceCapabilities } from './workers/capabilities.js';

export const WORKSTREAMS_FILE = 'workstreams.json';
export const STREAMS_DIR = 'streams';
export const DEFAULT_STREAM_ID = 'ws_default';
export const DEFAULT_STREAM_NAME = 'Default';

/** Entries that belong to a stream directory in the v2 layout. */
export const STREAM_ENTRIES = [
  'state.json',
  'tasks',
  'runs',
  'handoffs',
  'shared',
  'pending-questions.json',
  'attention-requests.json',
  'attention.json',
  'threads.jsonl',
  'ledger',
  'ledger.json',
  'renumbered',
  'id-sequence.json',
] as const;

/** Root-level entries that are shared by every stream and stay in `.workstream/`. */
export const SHARED_ROOT_ENTRIES = new Set([
  'worktrees',
  'backups',
  STREAMS_DIR,
  WORKSTREAMS_FILE,
]);

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function workspaceDataDir(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), DATA_DIR);
}

export function manifestPathFor(workspaceRoot: string): string {
  return path.join(workspaceDataDir(workspaceRoot), WORKSTREAMS_FILE);
}

export function streamDirFor(workspaceRoot: string, streamId: string): string {
  return path.join(workspaceDataDir(workspaceRoot), STREAMS_DIR, streamId);
}

export function hasWorkspaceManifest(workspaceRoot: string): boolean {
  return fs.existsSync(manifestPathFor(workspaceRoot));
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function normalizeRepoGithub(raw: unknown): WorkspaceRepo['github'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const owner = stringValue(record.owner);
  const repo = stringValue(record.repo);
  if (!owner || !repo) return undefined;
  // Preserve remote extension metadata (accountLogin, provider, remoteUrl, and
  // any future fields) so workflow switches and renames never drop them.
  return { ...record, owner, repo } as WorkspaceRepo['github'];
}

function normalizeRepos(raw: unknown): WorkspaceRepo[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceRepo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = stringValue(record.id);
    const repoPath = stringValue(record.path);
    const github = normalizeRepoGithub(record.github);
    if (!id) continue;
    if (!repoPath && !github) continue;
    const name = stringValue(record.name) ?? github?.repo;
    if (!name) continue;
    out.push({
      id,
      name,
      ...(repoPath && { path: repoPath }),
      ...(github && { github }),
    });
  }
  return out;
}

function normalizeStreams(raw: unknown): WorkspaceManifest['streams'] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceManifest['streams'] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = stringValue(record.id);
    const name = stringValue(record.name);
    if (!id || !name) continue;
    const createdAt = stringValue(record.createdAt) ?? new Date().toISOString();
    const updatedAt = stringValue(record.updatedAt) ?? createdAt;
    const description = stringValue(record.description);
    out.push({
      id,
      name,
      ...(description && { description }),
      createdAt,
      updatedAt,
      ...(record.archived === true && { archived: true }),
    });
  }
  return out;
}

export function readWorkspaceManifest(workspaceRoot: string): WorkspaceManifest | null {
  const file = manifestPathFor(workspaceRoot);
  if (!fs.existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Unreadable ${DATA_DIR}/${WORKSTREAMS_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid ${DATA_DIR}/${WORKSTREAMS_FILE}`);
  }
  const raw = parsed as Record<string, unknown>;
  const streams = normalizeStreams(raw.streams);
  const repos = normalizeRepos(raw.repos);
  const activeWorkstreamId = stringValue(raw.activeWorkstreamId) ??
    streams.find((stream) => !stream.archived)?.id ?? streams[0]?.id ?? '';
  const name = stringValue(raw.name);
  const icon = stringValue(raw.icon);
  const color = stringValue(raw.color);
  return {
    schemaVersion: 2,
    ...(name && { name }),
    ...(icon && { icon }),
    ...(color && { color }),
    repos,
    activeWorkstreamId,
    streams,
  };
}

export function writeWorkspaceManifest(workspaceRoot: string, manifest: WorkspaceManifest): void {
  writeJsonAtomic(manifestPathFor(workspaceRoot), {
    schemaVersion: 2,
    ...(manifest.name && { name: manifest.name }),
    ...(manifest.icon && { icon: manifest.icon }),
    ...(manifest.color && { color: manifest.color }),
    repos: manifest.repos,
    activeWorkstreamId: manifest.activeWorkstreamId,
    streams: manifest.streams,
  });
}

export function requireStream(
  manifest: WorkspaceManifest,
  id: string,
  workspaceRoot: string
): WorkspaceManifest['streams'][number] {
  const stream = manifest.streams.find((candidate) => candidate.id === id);
  if (!stream) {
    const available = manifest.streams.map((candidate) => `${candidate.name} (${candidate.id})`).join(', ') || '(none)';
    throw new Error(`Workstream "${id}" not found in ${workspaceRoot}. Available workstreams: ${available}`);
  }
  return stream;
}

export function resolveStreamStatePath(workspaceRoot: string, workstreamId?: string): string {
  const manifest = readWorkspaceManifest(workspaceRoot);
  if (!manifest) {
    if (workstreamId && workstreamId !== DEFAULT_STREAM_ID) {
      throw new Error(`Workstream "${workstreamId}" not found in ${workspaceRoot}.`);
    }
    return path.join(workspaceDataDir(workspaceRoot), 'state.json');
  }
  const id = workstreamId ?? manifest.activeWorkstreamId;
  requireStream(manifest, id, workspaceRoot);
  return path.join(streamDirFor(workspaceRoot, id), 'state.json');
}

export function generateStreamId(streams: ReadonlyArray<{ id: string }>): string {
  const taken = new Set(streams.map((stream) => stream.id));
  for (;;) {
    const id = `ws_${crypto.randomBytes(4).toString('hex')}`;
    if (!taken.has(id)) return id;
  }
}

/** Trim and enforce a non-empty, case-insensitively unique stream name. */
export function validateWorkstreamName(
  name: string,
  streams: ReadonlyArray<{ id: string; name: string }>,
  exceptId?: string
): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) throw new Error('Workstream name must not be empty.');
  if (trimmed.length > 120) throw new Error('Workstream name must be at most 120 characters.');
  const collision = streams.find((stream) =>
    stream.id !== exceptId && stream.name.trim().toLowerCase() === trimmed.toLowerCase());
  if (collision) {
    throw new Error(`A workstream named "${collision.name}" already exists in this workspace (${collision.id}).`);
  }
  return trimmed;
}

export function matchStream(
  manifest: WorkspaceManifest,
  target: string
): WorkspaceManifest['streams'][number] | null {
  const needle = target.trim().toLowerCase();
  if (!needle) return null;
  return manifest.streams.find((stream) => stream.id.toLowerCase() === needle) ??
    manifest.streams.find((stream) => stream.name.trim().toLowerCase() === needle) ?? null;
}

function gitRemoteUrl(repoRoot: string): string | undefined {
  try {
    const output = execFileSync('git', ['-C', repoRoot, 'remote', '-v'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    });
    const remotes: Array<{ name: string; url: string; kind: string }> = [];
    for (const line of output.split(/\r?\n/)) {
      const match = /^(\S+)\s+(.+) \((fetch|push)\)(?:\s+\[[^\]]+\])?$/.exec(line);
      if (match) remotes.push({ name: match[1], url: match[2], kind: match[3] });
    }
    return (remotes.find((remote) => remote.name === 'origin' && remote.kind === 'fetch') ??
      remotes.find((remote) => remote.kind === 'fetch') ?? remotes[0])?.url;
  } catch {
    return undefined;
  }
}

function slugify(value: string): string {
  const slug = value.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'repo';
}

function uniqueRepoId(name: string, used: Set<string>): string {
  const base = slugify(name);
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  return id;
}

function describeRepo(
  repoPath: string,
  relativePath: string,
  nameHint: string,
  used: Set<string>,
  resolveSshHost?: Parameters<typeof parseGitHubRemote>[1]
): WorkspaceRepo {
  const remoteUrl = gitRemoteUrl(repoPath);
  const parsed = remoteUrl ? parseGitHubRemote(remoteUrl, resolveSshHost) : null;
  const name = parsed?.repo ?? nameHint;
  return {
    id: uniqueRepoId(name, used),
    name,
    path: relativePath,
    ...(parsed && {
      github: { owner: parsed.owner, repo: parsed.repo, ...(remoteUrl && { remoteUrl }) },
    }),
  };
}

function hasGitDir(dir: string): boolean {
  try {
    fs.lstatSync(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect the Git repositories of a workspace. A repository root is one repo at
 * `.`; otherwise direct, non-hidden, non-symlink child directories are scanned.
 */
export function detectWorkspaceRepos(
  workspaceRoot: string,
  resolveSshHost?: Parameters<typeof parseGitHubRemote>[1]
): WorkspaceRepo[] {
  const root = path.resolve(workspaceRoot);
  if (!fs.existsSync(root)) return [];
  const used = new Set<string>();
  if (hasGitDir(root)) {
    const remoteUrl = gitRemoteUrl(root);
    const parsed = remoteUrl ? parseGitHubRemote(remoteUrl, resolveSshHost) : null;
    const name = parsed?.repo ?? (path.basename(root) || 'repo');
    return [{
      id: uniqueRepoId(name, used),
      name,
      path: '.',
      ...(parsed && {
        github: { owner: parsed.owner, repo: parsed.repo, ...(remoteUrl && { remoteUrl }) },
      }),
    }];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const repos: WorkspaceRepo[] = [];
  const realRoot = (() => {
    try { return fs.realpathSync(root); } catch { return root; }
  })();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const child = path.join(root, entry.name);
    if (!hasGitDir(child)) continue;
    try {
      const realChild = fs.realpathSync(child);
      const rel = path.relative(realRoot, realChild);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      repos.push(describeRepo(child, entry.name, entry.name, used, resolveSshHost));
    } catch {
      // A vanished or unreadable child is not a repository.
    }
  }
  return repos;
}

export function listWorkspaceRepos(workspaceRoot: string): WorkspaceRepo[] {
  const manifest = readWorkspaceManifest(workspaceRoot);
  return manifest ? manifest.repos : detectWorkspaceRepos(workspaceRoot);
}

export function isGitCheckoutDirectory(dir: string): boolean {
  try {
    if (!fs.statSync(dir).isDirectory() || !hasGitDir(dir)) return false;
    const output = execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    });
    return output.trim() === 'true';
  } catch {
    return false;
  }
}

function gitOriginRemoteUrl(repoRoot: string): string | undefined {
  try {
    const output = execFileSync('git', ['-C', repoRoot, 'config', '--get', 'remote.origin.url'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    });
    const url = output.trim();
    return url || undefined;
  } catch {
    return undefined;
  }
}

export function gitHubRemoteForCheckout(repoRoot: string): WorkspaceRepo['github'] | undefined {
  const remoteUrl = gitOriginRemoteUrl(repoRoot);
  const parsed = remoteUrl ? parseGitHubRemote(remoteUrl) : null;
  if (!parsed) return undefined;
  return { owner: parsed.owner, repo: parsed.repo, ...(remoteUrl && { remoteUrl }) };
}

export function isLocalWorkspaceRepo(
  workspaceRoot: string,
  repo: WorkspaceRepo
): repo is WorkspaceRepo & { path: string } {
  if (typeof repo.path !== 'string' || repo.path.trim().length === 0) return false;
  return isGitCheckoutDirectory(repoAbsolutePath(workspaceRoot, repo));
}

/**
 * Only local checkouts can receive workers, worktrees and merges. Remote-only
 * links and legacy placeholder paths that do not point at a real Git checkout
 * still participate in display, PR aggregation and cross-repo links via
 * `listWorkspaceRepos`.
 */
export function listLocalWorkspaceRepos(workspaceRoot: string): WorkspaceRepo[] {
  const root = path.resolve(workspaceRoot);
  return listWorkspaceRepos(root).filter((repo) => isLocalWorkspaceRepo(root, repo));
}

export function repoAbsolutePath(workspaceRoot: string, repo: WorkspaceRepo): string {
  if (typeof repo.path !== 'string' || repo.path.trim().length === 0) {
    throw new Error(
      `Repository "${repo.name}" (${repo.id}) is linked remotely only and has no local checkout in ${path.resolve(workspaceRoot)}.`
    );
  }
  return path.isAbsolute(repo.path) ? path.resolve(repo.path) : path.resolve(workspaceRoot, repo.path);
}

export function matchWorkspaceRepo(
  workspaceRoot: string,
  repos: ReadonlyArray<WorkspaceRepo>,
  target: string
): WorkspaceRepo | null {
  const root = path.resolve(workspaceRoot);
  const needle = target.trim().toLowerCase();
  if (!needle) return null;
  const tiers: Array<(repo: WorkspaceRepo) => boolean> = [
    (repo) => repo.id.toLowerCase() === needle,
    (repo) => repo.name.toLowerCase() === needle,
    (repo) => isLocalWorkspaceRepo(root, repo) && repo.path.toLowerCase() === needle,
    (repo) => isLocalWorkspaceRepo(root, repo) && repo.path !== '.' && path.basename(repo.path).toLowerCase() === needle,
    (repo) => !!repo.github && `${repo.github.owner}/${repo.github.repo}`.toLowerCase() === needle,
  ];
  for (const matches of tiers) {
    const found = repos.filter(matches);
    if (found.length === 1) return found[0];
    if (found.length > 1) {
      const ids = [...new Set(found.map((repo) => repo.id))];
      throw new Error(
        `Ambiguous targetRepo "${target}": matches multiple repositories (${ids.join(', ')}). ` +
          `Use one of these unique repository IDs: ${ids.join(', ')}.`
      );
    }
  }
  return null;
}

export interface ResolvedTargetRepo {
  repo: WorkspaceRepo | null;
  repoRoot: string;
  capabilities: WorkspaceCapabilities;
  availableRepos: WorkspaceRepo[];
  direct: boolean;
}

const DIRECT_CAPABILITIES: WorkspaceCapabilities = {
  hasGitRepo: false,
  hasGitWorktree: false,
  defaultBranch: null,
  hasGitHubRemote: false,
};

function formatRepoSuggestion(repos: ReadonlyArray<WorkspaceRepo>): string {
  return repos.map((repo) =>
    `${repo.id}${repo.name !== repo.id ? `/${repo.name}` : ''}${repo.github ? ` (${repo.github.owner}/${repo.github.repo})` : ''}`).join(', ') ||
    '(none)';
}

export function resolveTargetRepo(
  workspaceRoot: string,
  targetRepo: string | undefined,
  options?: { readOnly?: boolean }
): ResolvedTargetRepo {
  const root = path.resolve(workspaceRoot);
  const allRepos = listWorkspaceRepos(root);
  const repos = allRepos.filter((repo) => isLocalWorkspaceRepo(root, repo));
  const available = formatRepoSuggestion(repos);
  if (targetRepo !== undefined && targetRepo.trim()) {
    const matched = matchWorkspaceRepo(root, allRepos, targetRepo);
    if (matched && !isLocalWorkspaceRepo(root, matched)) {
      throw new Error(
        `Repository "${matched.name}" (${matched.id}) is linked remotely only and has no local checkout in ${root}. ` +
          `Available local repositories: ${available}.`
      );
    }
    const repo = matched && isLocalWorkspaceRepo(root, matched) ? matched : null;
    if (!repo) {
      throw new Error(`Unknown targetRepo "${targetRepo}" in ${root}. Available repositories: ${available}.`);
    }
    const repoRoot = repoAbsolutePath(root, repo);
    return { repo, repoRoot, capabilities: detectWorkspaceCapabilities(repoRoot), availableRepos: repos, direct: false };
  }
  if (repos.length === 0) {
    return {
      repo: null,
      repoRoot: root,
      capabilities: DIRECT_CAPABILITIES,
      availableRepos: repos,
      direct: true,
    };
  }
  if (repos.length === 1) {
    const repo = repos[0];
    const repoRoot = repoAbsolutePath(root, repo);
    return { repo, repoRoot, capabilities: detectWorkspaceCapabilities(repoRoot), availableRepos: repos, direct: false };
  }
  if (options?.readOnly) {
    return {
      repo: null,
      repoRoot: root,
      capabilities: DIRECT_CAPABILITIES,
      availableRepos: repos,
      direct: true,
    };
  }
  throw new Error(
    `This workspace has ${repos.length} repositories; pass targetRepo to choose one. Available repositories: ${available}.`
  );
}

export function resolveWorkerRepoRoot(workspaceRoot: string, targetRepo?: string | null): string {
  const root = path.resolve(workspaceRoot);
  if (!targetRepo) return root;
  const matched = matchWorkspaceRepo(root, listWorkspaceRepos(root), targetRepo);
  if (!matched) return root;
  if (!isLocalWorkspaceRepo(root, matched)) {
    throw new Error(
      `Repository "${matched.name}" (${matched.id}) is linked remotely only and has no local checkout in ${root}.`
    );
  }
  return repoAbsolutePath(root, matched);
}

function copyDir(src: string, dest: string): void {
  fs.cpSync(src, dest, { recursive: true, preserveTimestamps: true });
}

function setReadOnlyTree(target: string): void {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target)) setReadOnlyTree(path.join(target, entry));
    return;
  }
  try {
    fs.chmodSync(target, stat.mode & 0o555);
  } catch {
    // Backup preservation is best-effort on filesystems without POSIX modes.
  }
}

function makeWritableTree(target: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(target, stat.mode | 0o700);
    } catch {
      // Best-effort; the copy/remove below will report a real failure if needed.
    }
    for (const entry of fs.readdirSync(target)) makeWritableTree(path.join(target, entry));
    return;
  }
  try {
    fs.chmodSync(target, stat.mode | 0o200);
  } catch {
    // Best-effort.
  }
}

function removeWritable(target: string): void {
  makeWritableTree(target);
  fs.rmSync(target, { recursive: true, force: true });
}

/** Busy workers in one runs/ directory. Malformed metadata cannot prove safety. */
export function listBusyWorkersInRunsDir(runsDir: string): string[] {
  if (!fs.existsSync(runsDir)) return [];
  const busy: string[] = [];
  for (const entry of fs.readdirSync(runsDir)) {
    try {
      const meta = readJson<Record<string, unknown> | null>(path.join(runsDir, entry, 'meta.json'), null);
      if (!meta || (meta.status !== 'running' && meta.status !== 'pending')) continue;
      const id = typeof meta.workerId === 'string' && meta.workerId ? meta.workerId : entry;
      const task = typeof meta.taskId === 'string' && meta.taskId ? meta.taskId : 'unknown task';
      busy.push(`${id} (${task}, ${meta.status})`);
    } catch {
      // Malformed metadata cannot prove safety, but should not hide valid busy workers.
    }
  }
  return busy;
}

/** Busy workers in the flat data directory make moving the layout unsafe. */
export function listBusyWorkersForLayoutChange(workspaceRoot: string): string[] {
  return listBusyWorkersInRunsDir(path.join(workspaceDataDir(workspaceRoot), 'runs'));
}

export function assertNoBusyWorkersForLayoutChange(workspaceRoot: string): void {
  const busy = listBusyWorkersForLayoutChange(workspaceRoot);
  if (busy.length === 0) return;
  throw new Error(
    `Cannot upgrade or migrate the workspace while workers are running or pending: ${busy.join(', ')}. ` +
      'Wait for them to finish or stop them with interrupt_worker, then retry.'
  );
}

export function backupTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function createBackupDir(workspaceRoot: string, prefix = 'pre-v2-single-mode'): string {
  const base = path.join(workspaceDataDir(workspaceRoot), 'backups');
  ensureDir(base);
  const stamp = backupTimestamp();
  let candidate = path.join(base, `${prefix}-${stamp}`);
  for (let n = 2; fs.existsSync(candidate); n += 1) candidate = path.join(base, `${prefix}-${stamp}-${n}`);
  ensureDir(candidate);
  return candidate;
}

export function copyWorkspaceDataForBackup(workspaceRoot: string, backupDir: string): void {
  const dataDir = workspaceDataDir(workspaceRoot);
  if (!fs.existsSync(dataDir)) return;
  for (const entry of fs.readdirSync(dataDir)) {
    if (entry === 'worktrees' || entry === 'backups') continue;
    const destination = path.join(backupDir, entry);
    copyDir(path.join(dataDir, entry), destination);
    setReadOnlyTree(destination);
  }
}

/** Restore `.workstream/` from a backup while preserving worktrees and all backups. */
export function restoreWorkspaceDataBackup(workspaceRoot: string, backupDir: string): void {
  const dataDir = workspaceDataDir(workspaceRoot);
  if (!fs.existsSync(backupDir)) return;
  if (fs.existsSync(dataDir)) {
    for (const entry of fs.readdirSync(dataDir)) {
      if (entry === 'worktrees' || entry === 'backups') continue;
      removeWritable(path.join(dataDir, entry));
    }
  }
  ensureDir(dataDir);
  for (const entry of fs.readdirSync(backupDir)) {
    const destination = path.join(dataDir, entry);
    copyDir(path.join(backupDir, entry), destination);
    makeWritableTree(destination);
  }
}

function streamBackupRelativePath(workspaceRoot: string, streamDir: string): string {
  const dataDir = workspaceDataDir(workspaceRoot);
  const relative = path.relative(dataDir, path.resolve(streamDir));
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`Stream directory ${streamDir} is outside ${dataDir}`);
  }
  return relative;
}

/** Snapshot only one stream (or the legacy flat stream entries), never other workstreams. */
export function copyStreamDataForBackup(
  workspaceRoot: string,
  streamDir: string,
  backupDir: string
): void {
  const dataDir = workspaceDataDir(workspaceRoot);
  const relative = streamBackupRelativePath(workspaceRoot, streamDir);
  if (!relative) {
    for (const entry of STREAM_ENTRIES) {
      const source = path.join(dataDir, entry);
      if (!fs.existsSync(source)) continue;
      const destination = path.join(backupDir, entry);
      copyDir(source, destination);
      setReadOnlyTree(destination);
    }
    return;
  }
  if (!fs.existsSync(streamDir)) return;
  const destination = path.join(backupDir, relative);
  ensureDir(path.dirname(destination));
  copyDir(streamDir, destination);
  setReadOnlyTree(destination);
}

/** Restore only the target stream, leaving other workstreams and backups untouched. */
export function restoreStreamDataBackup(
  workspaceRoot: string,
  streamDir: string,
  backupDir: string
): void {
  const dataDir = workspaceDataDir(workspaceRoot);
  const relative = streamBackupRelativePath(workspaceRoot, streamDir);
  if (!fs.existsSync(backupDir)) return;
  if (!relative) {
    for (const entry of STREAM_ENTRIES) {
      const target = path.join(dataDir, entry);
      if (fs.existsSync(target)) removeWritable(target);
    }
    ensureDir(dataDir);
    for (const entry of fs.readdirSync(backupDir)) {
      const destination = path.join(dataDir, entry);
      copyDir(path.join(backupDir, entry), destination);
      makeWritableTree(destination);
    }
    return;
  }
  const source = path.join(backupDir, relative);
  if (!fs.existsSync(source)) return;
  if (fs.existsSync(streamDir)) removeWritable(streamDir);
  ensureDir(path.dirname(streamDir));
  copyDir(source, streamDir);
  makeWritableTree(streamDir);
}

/** Ensure `.workstream/` is ignored when the workspace root itself is a Git checkout. */
export function ensureWorkstreamGitExcluded(workspaceRoot: string): void {
  const root = path.resolve(workspaceRoot);
  try {
    const dotGit = path.join(root, '.git');
    if (!fs.existsSync(dotGit)) return;
    let gitDir = dotGit;
    if (fs.statSync(dotGit).isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
      if (!match) return;
      gitDir = path.resolve(root, match[1].trim());
    }
    const infoDir = path.join(gitDir, 'info');
    if (!fs.existsSync(infoDir)) return;
    const excludePath = path.join(infoDir, 'exclude');
    const gitignorePath = path.join(root, '.gitignore');
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    const covered = `${existing}\n${gitignore}`.split('\n')
      .some((line) => line.trim().replace(/\/$/, '') === DATA_DIR);
    if (covered) return;
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(excludePath, `${prefix}${DATA_DIR}/\n`, 'utf8');
  } catch {
    // Excluding the data dir is best-effort; never block migration.
  }
}

export function flatPayloadEntries(workspaceRoot: string): string[] {
  const dataDir = workspaceDataDir(workspaceRoot);
  const out: string[] = [];
  for (const entry of STREAM_ENTRIES) {
    if (fs.existsSync(path.join(dataDir, entry))) out.push(entry);
  }
  return out;
}

function defaultStreamState(workspaceRoot: string, streamDir: string, title: string, description?: string, createdAt?: string) {
  const timestamp = new Date().toISOString();
  return {
    ...(description && { description }),
    active: true,
    title,
    workspaceRoot,
    workstreamDir: streamDir,
    initialized: true,
    taskSource: 'native' as const,
    githubProject: {
      enabled: false,
      autoSyncOnTaskUpdate: true,
      lastSyncedAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorDetail: null,
      syncing: false,
    },
    createdAt: createdAt ?? timestamp,
    updatedAt: timestamp,
  };
}

export interface UpgradeLayoutResult {
  manifest: WorkspaceManifest;
  moved: string[];
  createdDefaultState: boolean;
  backupDir: string | null;
}

function rewriteMovedPath(value: unknown, oldDataDir: string, streamDir: string): unknown {
  if (typeof value !== 'string') return value;
  const prefix = `${oldDataDir}${path.sep}`;
  if (!value.startsWith(prefix)) return value;
  const relative = value.slice(prefix.length);
  const top = relative.split(path.sep)[0];
  if (!(STREAM_ENTRIES as readonly string[]).includes(top)) return value;
  return path.join(streamDir, relative);
}

function rewriteJsonPaths(
  file: string,
  mutate: (record: Record<string, unknown>) => void
): void {
  if (!fs.existsSync(file)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Unreadable non-critical artifacts stay untouched.
    return;
  }
  const before = JSON.stringify(parsed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const record = parsed as Record<string, unknown>;
  mutate(record);
  if (JSON.stringify(record) !== before) {
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8');
  }
}

/**
 * Rewrite absolute references into moved stream entries after a flat layout
 * upgrade. Shared roots (`worktrees`, `backups`, `streams`) are left intact.
 */
export function rewriteMovedStreamPaths(streamDir: string): void {
  const oldDataDir = path.dirname(path.dirname(streamDir));
  const rewrite = (value: unknown) => rewriteMovedPath(value, oldDataDir, streamDir);

  const tasksDir = path.join(streamDir, 'tasks');
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir)) {
      rewriteJsonPaths(path.join(tasksDir, entry, 'task.json'), (record) => {
        if (!Array.isArray(record.links)) return;
        for (const link of record.links) {
          if (!link || typeof link !== 'object') continue;
          const item = link as Record<string, unknown>;
          for (const key of ['document', 'experiment']) {
            const target = item[key];
            if (target && typeof target === 'object' && typeof (target as { path?: unknown }).path === 'string') {
              (target as { path: unknown }).path = rewrite((target as { path: string }).path);
            }
          }
        }
      });
    }
  }

  for (const name of ['attention-requests.json', 'attention.json', 'pending-questions.json']) {
    const file = path.join(streamDir, name);
    if (!fs.existsSync(file)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    let changed = false;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      for (const key of ['resolvedPath', 'target']) {
        if (typeof record[key] !== 'string') continue;
        const next = rewrite(record[key]) as string;
        if (next !== record[key]) {
          record[key] = next;
          changed = true;
        }
      }
    }
    if (changed) fs.writeFileSync(file, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  }

  const threadsFile = path.join(streamDir, 'threads.jsonl');
  if (fs.existsSync(threadsFile)) {
    let changed = false;
    const lines = fs.readFileSync(threadsFile, 'utf8').split('\n').map((line) => {
      if (!line.trim()) return line;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (!Array.isArray(parsed.attachments)) return line;
        const original = parsed.attachments;
        const attachments = original.map((attachment) => rewrite(attachment));
        if (attachments.every((attachment, index) => attachment === original[index])) return line;
        changed = true;
        return JSON.stringify({ ...parsed, attachments });
      } catch {
        return line;
      }
    });
    if (changed) fs.writeFileSync(threadsFile, lines.join('\n'), 'utf8');
  }

  const runsDir = path.join(streamDir, 'runs');
  if (fs.existsSync(runsDir)) {
    for (const entry of fs.readdirSync(runsDir)) {
      rewriteJsonPaths(path.join(runsDir, entry, 'meta.json'), (record) => {
        if (typeof record.handoffPath === 'string') record.handoffPath = rewrite(record.handoffPath);
      });
    }
  }
}

/**
 * Move flat `.workstream/*` stream data into `.workstream/streams/ws_default/`
 * without touching task contents. Used by the migration tool and when a second
 * workstream is added to an older project. A read-only backup is written before
 * any move so a failed upgrade can restore the original flat layout.
 */
export function upgradeFlatLayoutToMultiStream(
  workspaceRoot: string,
  options?: {
    streamName?: string;
    cleanState?: (state: Record<string, unknown>, streamDir: string) => void;
    backupDir?: string;
  }
): UpgradeLayoutResult {
  const root = path.resolve(workspaceRoot);
  const dataDir = workspaceDataDir(root);
  const existingManifest = readWorkspaceManifest(root);
  if (existingManifest) {
    return { manifest: existingManifest, moved: [], createdDefaultState: false, backupDir: null };
  }

  assertNoBusyWorkersForLayoutChange(root);
  const backupDir = options?.backupDir ?? createBackupDir(root, 'pre-v2-single-mode');
  if (!options?.backupDir || !fs.existsSync(backupDir)) {
    copyWorkspaceDataForBackup(root, backupDir);
  }

  const flatStatePath = path.join(dataDir, 'state.json');
  const flatState = readJson<Record<string, unknown> | null>(flatStatePath, null);
  const createdDefaultState = !flatState;
  const streamId = DEFAULT_STREAM_ID;
  const streamDir = streamDirFor(root, streamId);
  const movedEntries = flatPayloadEntries(root);
  const moved: Array<{ from: string; to: string }> = [];

  const timestamp = new Date().toISOString();
  const title = typeof flatState?.title === 'string' && flatState.title.trim()
    ? flatState.title.trim()
    : (path.basename(root) || DEFAULT_STREAM_NAME);
  const description = typeof flatState?.description === 'string' && flatState.description.trim()
    ? flatState.description.trim()
    : undefined;
  const manifest: WorkspaceManifest = {
    schemaVersion: 2,
    ...(title && { name: title }),
    repos: detectWorkspaceRepos(root),
    activeWorkstreamId: streamId,
    streams: [{
      id: streamId,
      name: options?.streamName?.trim() || title || DEFAULT_STREAM_NAME,
      ...(description && { description }),
      createdAt: typeof flatState?.createdAt === 'string' ? flatState.createdAt : timestamp,
      updatedAt: timestamp,
    }],
  };

  try {
    ensureDir(streamDir);
    for (const entry of movedEntries) {
      if (entry === 'state.json') continue;
      const from = path.join(dataDir, entry);
      const to = path.join(streamDir, entry);
      if (fs.existsSync(to)) throw new Error(`Cannot upgrade layout: ${path.relative(root, to)} already exists`);
      fs.renameSync(from, to);
      moved.push({ from, to });
    }
    let nextState: Record<string, unknown>;
    if (flatState) {
      nextState = { ...flatState, workspaceRoot: root, workstreamDir: streamDir, updatedAt: timestamp };
      if (nextState.initialized === undefined) nextState.initialized = true;
    } else {
      nextState = defaultStreamState(root, streamDir, title, description);
    }
    options?.cleanState?.(nextState, streamDir);
    writeJsonAtomic(path.join(streamDir, 'state.json'), nextState);
    rewriteMovedStreamPaths(streamDir);
    writeWorkspaceManifest(root, manifest);
    if (fs.existsSync(flatStatePath)) fs.rmSync(flatStatePath, { force: true });
    return { manifest, moved: movedEntries, createdDefaultState, backupDir };
  } catch (error) {
    try {
      restoreWorkspaceDataBackup(root, backupDir);
    } catch {
      // Keep the original failure; the backup remains available for manual recovery.
    }
    throw error;
  }
}
