#!/usr/bin/env node
/**
 * node scripts/cleanup-worktrees.mjs [--workspace <primary checkout>] [--dry-run | --apply] [--json] [--no-github]
 *
 * Run --apply only with exclusive access. Rechecking cannot lock out editors
 * or a runner resuming a worker. --no-github skips both PR and remote
 * queries, so all remote-tracking refs are retained.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const heads = 'refs/heads/ws/';
const tracking = 'refs/remotes/origin/ws/';
const backups = 'refs/workstream-backup/ws/';
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const env = {
  ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: os.devNull,
  GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1',
};
// Do not let a caller's checkout/index override cwd, or an ambient token
// override the per-owner account selection.
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[key];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
      maxBuffer: 16 * 1024 * 1024, ...options,
    });
  } catch (error) {
    // Remote URLs and gh error output may contain credentials.
    const failure = new Error(`${command} ${args[0]} failed (${error.status ?? error.code ?? 'unknown'})`);
    failure.status = error.status;
    throw failure;
  }
}

function git(cwd, ...args) {
  return run('git', args, { cwd });
}

function registry(root) {
  return git(root, 'worktree', 'list', '--porcelain', '-z').split('\0\0').filter(Boolean).map(record => {
    const [first, ...fields] = record.split('\0');
    check(first.startsWith('worktree '), 'Invalid worktree record');
    return { dir: first.slice(9), fields };
  });
}

// Keep every collision blocked for the entire run, including later tip checks.
const caseConflicts = new Set();
function refs(root, ...prefixes) {
  const result = new Map();
  const seen = new Set();
  for (const line of git(root, 'for-each-ref', '--ignore-case', '--format=%(refname) %(objectname) %(symref)', ...prefixes).split('\n')) {
    if (!line) continue;
    const [name, sha, symref] = line.split(' ');
    check(oid.test(sha), 'Invalid ref object ID');
    const key = name.toLowerCase();
    if (seen.has(key)) caseConflicts.add(key);
    seen.add(key);
    result.set(name, { sha, symref });
  }
  return result;
}

function ancestor(root, tip, target) {
  check(oid.test(tip) && oid.test(target), 'Invalid commit ID');
  try {
    git(root, 'merge-base', '--is-ancestor', tip, target);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

function mergedPulls(root) {
  const url = git(root, 'remote', 'get-url', 'origin').trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(url);
  check(match, 'Cannot verify GitHub origin');
  const [, owner, name] = match;
  const repo = `${owner}/${name}`;
  let token;
  try {
    token = run('gh', ['auth', 'token', '-u', owner]).trim();
  } catch {
    token = run('gh', ['auth', 'token']).trim();
  }
  check(token, 'Missing GitHub token');
  const output = run('gh', ['api', '--hostname', 'github.com', '--paginate',
    `repos/${repo}/pulls?state=closed&base=main&per_page=100`, '--jq',
    '.[] | select(.merged_at != null) | [.number,.head.repo.full_name,.head.ref,.head.sha,.base.repo.full_name,.base.ref,.merge_commit_sha] | @tsv'],
    { env: { ...env, GH_TOKEN: token } });
  const sameRepo = value => value?.toLowerCase() === repo.toLowerCase();
  return output.split('\n').map(line => line.split('\t'))
    .filter(([, headRepo, , , baseRepo, base]) => sameRepo(headRepo) && sameRepo(baseRepo) && base === 'main');
}

function deliveryVerifier(root, noGithub) {
  let pulls, queryError;
  return (branch, sha, base) => {
    const candidates = git(root, 'for-each-ref', '--format=%(refname)\t%(objectname)\t%(symref)', 'refs/heads')
      .split('\n').map(line => line.split('\t')).filter(([name]) => name.toLowerCase() === 'refs/heads/main');
    check(candidates.length === 1 && candidates[0][0] === 'refs/heads/main' && candidates[0][2] === '',
      'Expected a unique, non-symbolic refs/heads/main');
    const main = candidates[0][1];
    if (ancestor(root, sha, main)) return base === sha ? 'baseCommit protected by main' : 'ancestor of main';
    check(!noGithub, 'Not on main and GitHub disabled');
    if (!pulls && !queryError) {
      try { pulls = mergedPulls(root); } catch (error) { queryError = error; }
    }
    if (queryError) throw queryError;
    const matches = pulls.filter(([, , ref, head]) => ref === branch && head === sha);
    check(matches.length === 1 && ancestor(root, matches[0][6], main), 'No unique merged PR for this tip on main');
    return `merged PR #${matches[0][0]}`;
  };
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function directory(dir) {
  check(stat(dir)?.isDirectory() && fs.realpathSync(dir) === dir, 'Missing or redirected directory');
}

function readState(file) {
  check(stat(file)?.isFile(), 'Missing or redirected Git state');
  const data = fs.readFileSync(file, 'utf8').trimEnd();
  check(data && !data.includes('\0') && !data.includes('\uFFFD'), 'Invalid Git state');
  return data;
}

// During rebase and bisect the registry may show only a detached HEAD.
// Inspect the primary and every linked gitdir, including checkouts outside
// .workstream. A missing registration or unreadable state must fail closed.
function checkOperations(root, records, ref) {
  const common = git(root, 'rev-parse', '--absolute-git-dir').trim();
  const linked = path.join(common, 'worktrees');
  const admins = new Set([common]);
  if (stat(linked)) {
    directory(linked);
    for (const name of fs.readdirSync(linked)) admins.add(path.join(linked, name));
  }
  for (const { dir, fields } of records) {
    directory(dir);
    let admin = common;
    if (dir !== root) {
      const pointer = readState(path.join(dir, '.git'));
      check(pointer.startsWith('gitdir: '), 'Invalid worktree pointer');
      admin = path.resolve(dir, pointer.slice(8));
      check(path.dirname(admin) === linked, 'Unexpected worktree gitdir');
    }
    check(admins.delete(admin), 'Unknown or duplicate worktree gitdir');
    directory(admin);
    if (dir !== root) {
      const target = readState(path.join(admin, 'gitdir'));
      check(path.resolve(admin, target) === path.join(dir, '.git'), 'Mismatched worktree pointer');
    }
    const head = readState(path.join(admin, 'HEAD'));
    const attached = head.startsWith('ref: refs/heads/') && fields.includes(`branch ${head.slice(5)}`);
    check(attached || (oid.test(head) && fields.includes('detached') && fields.includes(`HEAD ${head}`)),
      'Unreadable or changed worktree HEAD');

    checkOperationState(admin, ref.toLowerCase());
  }
  check(!admins.size, 'Incomplete worktree registry');
}

function checkOperationState(admin, ref) {
  for (const operation of ['rebase-merge', 'rebase-apply']) {
    const state = path.join(admin, operation);
    if (!stat(state)) continue;
    directory(state);
    const original = readState(path.join(state, 'head-name')).toLowerCase();
    check(/^refs\/heads\/\S+$/.test(original) && original !== ref, `Branch in use or unknown during ${operation}`);
    // --update-refs can also rewrite branches other than head-name.
    check(!stat(path.join(state, 'update-refs')), 'Pending rebase ref updates');
  }
  const start = path.join(admin, 'BISECT_START');
  const log = path.join(admin, 'BISECT_LOG');
  const hasLog = stat(log);
  if (hasLog || stat(start)) {
    if (hasLog) readState(log);
    const original = readState(start).toLowerCase();
    check(!/\s/.test(original) && original !== ref && `refs/heads/${original}` !== ref, 'Branch in use during bisect');
  }
  // These operations do not reliably record an original branch name.
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'index.lock']) {
    check(!stat(path.join(admin, marker)), `Git operation in progress: ${marker}`);
  }
}

function worker(root, id, dir) {
  const data = path.join(root, '.workstream');
  const file = path.join(data, 'runs', id, 'meta.json');
  check(stat(file)?.isFile() && fs.realpathSync(file) === file, 'Missing or redirected worker metadata');
  const raw = fs.readFileSync(file, 'utf8');
  const meta = JSON.parse(raw);
  check(meta.workerId === id && meta.branchName === `ws/${id}` && meta.worktreePath === dir,
    'Worker identity mismatch');
  check(['completed', 'failed', 'interrupted'].includes(meta.status), `Worker status: ${meta.status}`);
  if (meta.pid != null) {
    check(Number.isSafeInteger(meta.pid) && meta.pid > 0, 'Invalid worker PID');
    try {
      process.kill(meta.pid, 0);
      throw new Error('Live worker PID');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  check(oid.test(meta.baseCommit), 'Missing baseCommit: manual review required');
  const state = path.join(data, 'state.json');
  if (stat(state)) {
    const source = JSON.parse(fs.readFileSync(state, 'utf8')).taskSource;
    check(source && meta.taskSource === source, 'Worker source mismatch');
  }
  return { raw, base: meta.baseCommit };
}

// Git can skip unreadable directories with a warning, and does not track
// empty directories. Reject anything outside the ordinary tracked file set.
function inspectFiles(dir, entries) {
  const files = new Set();
  for (const entry of entries) {
    if (!entry) continue;
    check(/^H 100(644|755) /.test(entry), 'Special index entry, symlink or submodule');
    const file = path.join(dir, entry.slice(entry.indexOf('\t') + 1));
    files.add(file);
  }
  const device = stat(dir).dev;
  function walk(parent) {
    const names = fs.readdirSync(parent);
    check(names.length, 'Untracked empty directory');
    for (const name of names) {
      if (parent === dir && name === '.git') continue;
      const file = path.join(parent, name);
      const info = stat(file);
      check(info?.dev === device, 'Missing path or mount boundary');
      if (info.isDirectory()) walk(file);
      else check(info.isFile() && files.delete(file), 'Unexpected worktree entry');
    }
  }
  walk(dir);
  check(!files.size, 'Missing tracked file');
}

function usesBranch(record, ref) {
  return record.fields.some(field => field.toLowerCase() === `branch ${ref.toLowerCase()}`);
}

function inspectTree(root, dir, ref, sha, records) {
  const registered = records.filter(r => r.dir === dir || usesBranch(r, ref));
  check(registered.length === 1 && registered[0].dir === dir &&
    registered[0].fields.includes(`branch ${ref}`) && registered[0].fields.includes(`HEAD ${sha}`) &&
    !registered[0].fields.some(f => /^(locked|prunable|detached)/.test(f)), 'Locked, missing or mismatched registration');
  directory(dir);
  check(stat(dir).dev === stat(root).dev, 'Worktree crosses mount boundary');
  const common = git(root, 'rev-parse', '--absolute-git-dir').trim();
  const admin = git(dir, 'rev-parse', '--absolute-git-dir').trim();
  directory(admin);
  check(dir !== root && stat(path.join(dir, '.git'))?.isFile() &&
    git(dir, 'rev-parse', '--show-toplevel').trim() === dir &&
    git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim() === common &&
    path.dirname(admin) === path.join(common, 'worktrees') &&
    path.resolve(admin, fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim()) === path.join(dir, '.git') &&
    git(dir, 'symbolic-ref', 'HEAD').trim() === ref && git(dir, 'rev-parse', 'HEAD').trim() === sha,
    'Worktree identity mismatch');
  const operations = ['rebase-merge', 'rebase-apply', 'BISECT_START', 'BISECT_LOG', 'info/sparse-checkout'];
  check(!operations.some(name => stat(path.join(admin, name))), 'Git operation or sparse checkout');
  check(!git(dir, '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '-z',
    '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'), 'Dirty, untracked or ignored files');
  inspectFiles(dir, git(dir, 'ls-files', '-v', '--stage', '-z').split('\0'));
}

function verifyTip(root, ref, sha) {
  const current = refs(root, ref).get(ref);
  check(!caseConflicts.has(ref.toLowerCase()), 'Case-colliding refs');
  check(current?.sha === sha && !current.symref, 'Ref changed or symbolic');
}

function removeRef(root, ref, sha) {
  git(root, 'update-ref', '--no-deref', '-d', ref, sha);
  check(!refs(root, ref).has(ref), 'Ref removal not confirmed');
}

function processWorker(root, id, sha, verify, apply, results) {
  const ref = heads + id;
  const backup = backups + id;
  const container = path.join(root, '.workstream', 'worktrees');
  const dir = path.join(container, id);
  const branch = { kind: 'branch', name: ref, sha, backup, status: 'blocked' };
  results.push(branch);
  let tree, writing = false;
  try {
    check(/^wrk_[\w-]+$/.test(id) && path.relative(container, dir) === id, 'Not a managed worker ID');
    const initial = registry(root);
    if (stat(dir) || initial.some(r => r.dir === dir)) {
      tree = { kind: 'worktree', name: dir, sha, status: 'blocked' };
      results.push(tree);
    }
    const meta = worker(root, id, dir);
    const validate = (expectTree) => {
      verifyTip(root, ref, sha);
      const records = registry(root);
      if (expectTree) inspectTree(root, dir, ref, sha, records);
      else check(!stat(dir) && !records.some(r => r.dir === dir || usesBranch(r, ref)),
        'Branch checked out or worktree still present');
      checkOperations(root, records, ref);
      check(worker(root, id, dir).raw === meta.raw, 'Worker changed');
    };
    validate(Boolean(tree));
    const evidence = verify(`ws/${id}`, sha, meta.base);
    const existing = refs(root, backup).get(backup);
    check(!existing || (!existing.symref && existing.sha === sha), 'Conflicting backup');
    branch.reason = evidence;
    if (tree) tree.reason = evidence;
    if (!apply) {
      branch.status = 'eligible';
      if (tree) tree.status = 'eligible';
      return;
    }

    writing = true;
    if (!existing) git(root, 'update-ref', '--no-deref', backup, sha, '0'.repeat(sha.length));
    const verifyBackup = () => {
      verifyTip(root, backup, sha);
      check(git(root, 'rev-parse', '--verify', backup + '^{commit}').trim() === sha, 'Backup not recoverable');
    };
    verifyBackup();
    if (tree) {
      verify(`ws/${id}`, sha, meta.base);
      validate(true);
      git(root, 'worktree', 'remove', dir);
      check(!stat(dir) && !registry(root).some(r => r.dir === dir), 'Worktree removal not confirmed');
      tree.status = 'removed';
    }
    verify(`ws/${id}`, sha, meta.base);
    verifyBackup();
    validate(false);
    removeRef(root, ref, sha);
    branch.status = 'removed';
  } catch (error) {
    branch.reason = error.message;
    if (tree && tree.status !== 'removed') tree.reason = error.message;
    if (writing) {
      if (tree?.status === 'blocked') tree.status = 'failed';
      else branch.status = 'failed';
    }
  }
}

function remoteHeads(root) {
  const spec = git(root, 'config', '--get-all', 'remote.origin.fetch').trim();
  check(/^\+?refs\/heads\/(ws\/)?\*:refs\/remotes\/origin\/\1\*$/.test(spec), 'Unexpected origin refspec');
  const live = new Set();
  const output = git(root, 'ls-remote', '--heads', 'origin');
  for (const line of output.split('\n')) {
    if (!line) continue;
    const [sha, ref, extra] = line.split('\t');
    check(oid.test(sha) && ref?.startsWith('refs/heads/') && !/\s/.test(ref) && extra === undefined,
      'Invalid remote response');
    const key = ref.toLowerCase();
    if (key.startsWith(heads)) live.add(key.slice(heads.length));
  }
  return live;
}

function processTracking(root, items, apply, noGithub) {
  if (!items.length) return;
  if (noGithub) {
    for (const item of items) item.reason = 'Remote comparison disabled by --no-github';
    return;
  }
  let live;
  try {
    live = remoteHeads(root);
    if (apply) for (const id of remoteHeads(root)) live.add(id);
  } catch (error) {
    for (const item of items) item.reason = error.message;
    return;
  }
  for (const item of items) {
    if (live.has(item.name.slice(tracking.length).toLowerCase())) {
      item.reason = 'Still present on origin';
      continue;
    }
    try {
      verifyTip(root, item.name, item.sha);
    } catch (error) {
      item.reason = error.message;
      continue;
    }
    try {
      item.reason = 'Absent from live origin heads';
      if (apply) removeRef(root, item.name, item.sha);
      item.status = apply ? 'removed' : 'eligible';
    } catch (error) {
      item.status = 'failed';
      item.reason = error.message;
    }
  }
}

function main() {
  const { values } = parseArgs({ options: {
    workspace: { type: 'string', default: process.cwd() }, 'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' }, json: { type: 'boolean' }, 'no-github': { type: 'boolean' },
  } });
  check(!(values.apply && values['dry-run']), 'Choose either --apply or --dry-run');
  const root = fs.realpathSync(values.workspace);
  const records = registry(root);
  check(records[0]?.dir === root && git(root, 'rev-parse', '--show-toplevel').trim() === root,
    'Use --workspace with the primary checkout');
  const results = [];
  const verify = deliveryVerifier(root, values['no-github']);
  const cache = [];
  const inventory = refs(root, heads, tracking);
  for (const [name, { sha }] of inventory) {
    if (name.startsWith(heads)) processWorker(root, name.slice(heads.length), sha, verify, values.apply, results);
    if (name.startsWith(tracking)) cache.push({ kind: 'tracking', name, sha, status: 'blocked' });
  }
  const container = path.join(root, '.workstream', 'worktrees');
  const paths = new Set(records.slice(1).map(r => r.dir));
  if (stat(container)?.isDirectory() && fs.realpathSync(container) === container) {
    for (const id of fs.readdirSync(container)) paths.add(path.join(container, id));
  }
  for (const name of paths) {
    if (!results.some(item => item.kind === 'worktree' && item.name === name)) {
      results.push({ kind: 'worktree', name, status: 'blocked', reason: 'Outside workspace or no matching ws branch' });
    }
  }
  processTracking(root, cache, values.apply, values['no-github']);
  results.push(...cache);
  const mode = values.apply ? 'apply' : 'dry-run';
  if (values.json) console.log(JSON.stringify({ mode, results }, null, 2));
  else {
    console.log(mode);
    for (const item of results) {
      const tip = item.sha ? ' ' + item.sha : '';
      const backup = item.backup && item.status !== 'blocked' ? ' → ' + item.backup : '';
      console.log(`[${item.status}] ${item.kind} ${item.name}${tip} — ${item.reason}${backup}`);
    }
  }
  if (results.some(item => item.status === 'failed')) process.exitCode = 1;
}

try { main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
