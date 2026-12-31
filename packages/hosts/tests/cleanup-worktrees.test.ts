import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

const script = path.resolve(import.meta.dirname, '../scripts/cleanup-worktrees.mjs');
type Item = { kind: string; name: string; status: string; reason: string; backup?: string };

function fixture(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-ws-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'primary checkout');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  // A test launched from a Git hook must never inherit its real checkout.
  const env = {
    HOME: tmp, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_ALLOW_PROTOCOL: 'file',
  };
  function shim(name: string, body: string) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(root, '.gitignore'), '.workstream/\n.env\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const trees = path.join(root, '.workstream', 'worktrees');

  function add(id: string, patch: Record<string, unknown> = {}, checkout = true) {
    const dir = path.join(trees, id);
    const branch = 'ws/' + id;
    if (checkout) git('worktree', 'add', '-q', '-b', branch, dir);
    else git('branch', branch);
    const run = path.join(root, '.workstream', 'runs', id);
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'meta.json'), JSON.stringify({
      workerId: id, branchName: branch, worktreePath: dir, baseCommit: base,
      status: 'completed', taskSource: 'native', ...patch,
    }));
    return dir;
  }
  function invoke(...args: string[]) {
    return spawnSync(process.execPath, [script, '--workspace', root, '--json', ...args],
      { cwd: tmp, encoding: 'utf8', env });
  }
  function run(...args: string[]) {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report: { mode: string; results: Item[] } = JSON.parse(result.stdout);
    assert.equal(report.mode, args.includes('--apply') ? 'apply' : 'dry-run');
    return report.results;
  }
  const snapshot = () => [git('show-ref'), git('worktree', 'list', '--porcelain', '-z')];
  return { tmp, root, base, git, add, run, invoke, shim, snapshot };
}

test('default and explicit previews leave refs, registrations, metadata and index untouched', t => {
  const { root, base, git, add, run, invoke, snapshot } = fixture(t);
  const dir = add('wrk_clean');
  const index = git('-C', dir, 'rev-parse', '--absolute-git-dir') + '/index';
  const meta = path.join(root, '.workstream/runs/wrk_clean/meta.json');
  const before = [...snapshot(), fs.statSync(index).mtimeMs, fs.readFileSync(meta)];
  const preview = run();
  assert.deepEqual(preview, run('--dry-run', '--no-github'));
  assert.equal(preview.length, 2);
  assert.ok(preview.every(i => i.status === 'eligible'));
  assert.notEqual(invoke('--dry-run', '--apply').status, 0);
  assert.notEqual(invoke('--apply', '--unknown').status, 0);
  assert.deepEqual([...snapshot(), fs.statSync(index).mtimeMs, fs.readFileSync(meta)], before);
  assert.ok(fs.existsSync(dir));

  const applied = run('--apply', '--no-github');
  assert.deepEqual(applied.map(i => i.status), ['removed', 'removed']);
  assert.ok(!fs.existsSync(dir));
  assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length, 2);
  assert.equal(git('branch', '--list', 'ws/*'), '');
  assert.equal(git('rev-parse', 'refs/workstream-backup/ws/wrk_clean'), base);
  assert.deepEqual(run('--apply'), []);
  assert.ok(fs.existsSync(meta));
});

test('preserves changes, ignored secrets, active states, live PIDs and unmerged commits', t => {
  const { git, add, run, snapshot } = fixture(t);
  for (const status of ['running', 'pending', 'waiting']) add('wrk_' + status, { status });
  add('wrk_live', { pid: process.pid });
  const ignored = path.join(add('wrk_env'), '.env');
  fs.writeFileSync(ignored, 'keep');
  const dirty = path.join(add('wrk_dirty'), '.gitignore');
  fs.appendFileSync(dirty, 'local');
  fs.writeFileSync(path.join(add('wrk_untracked'), 'notes'), 'keep');
  const staged = add('wrk_staged');
  fs.writeFileSync(path.join(staged, 'staged'), 'keep');
  git('-C', staged, 'add', 'staged');
  const hidden = add('wrk_hidden');
  git('-C', hidden, 'update-index', '--assume-unchanged', '.gitignore');
  fs.writeFileSync(path.join(hidden, '.gitignore'), 'hidden');
  const ahead = add('wrk_ahead');
  git('-C', ahead, 'commit', '-qm', 'not delivered', '--allow-empty');
  const before = snapshot();
  const items = run('--apply', '--no-github');
  assert.equal(items.length, 20);
  assert.ok(items.every(i => i.status === 'blocked' && i.reason));
  assert.match(items.find(i => i.name === ahead)!.reason, /Not on main/);
  assert.match(items.find(i => i.name.endsWith('wrk_live'))!.reason, /PID/);
  assert.deepEqual(snapshot(), before);
  assert.equal(fs.readFileSync(ignored, 'utf8'), 'keep');
  assert.ok(fs.readFileSync(dirty, 'utf8').endsWith('local'));
});

test('ignores grafts that make an unmerged worker appear to be a parent of main', t => {
  const { root, git, add, run, snapshot } = fixture(t);
  const dir = add('wrk_graft');
  const ref = 'refs/heads/ws/wrk_graft';
  git('-C', dir, 'commit', '-qm', 'undelivered', '--allow-empty');
  git('commit', '-qm', 'independent main change', '--allow-empty');
  const tip = git('rev-parse', ref);
  const main = git('rev-parse', 'main');
  assert.throws(() => git('merge-base', '--is-ancestor', tip, main), { status: 1 });
  fs.mkdirSync(path.join(root, '.git/info'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git/info/grafts'), `${main} ${tip}\n`);
  assert.equal(git('merge-base', '--is-ancestor', tip, main), '');

  const before = snapshot();
  for (const mode of ['--dry-run', '--apply']) {
    const report = run(mode, '--no-github');
    for (const name of [dir, ref]) {
      const item = report.find(i => i.name === name)!;
      assert.equal(item.status, 'blocked');
      assert.match(item.reason, /Not on main/);
    }
    assert.ok(fs.existsSync(dir));
    assert.equal(git('rev-parse', ref), tip);
    assert.deepEqual(snapshot(), before);
  }
});

test('a tag named refs/heads/main cannot replace a missing main branch', t => {
  const { git, add, run, snapshot } = fixture(t);
  const dir = add('wrk_unmerged');
  git('-C', dir, 'commit', '-qm', 'undelivered', '--allow-empty');
  const ref = 'refs/heads/ws/wrk_unmerged';
  const tip = git('show-ref', '--verify', '--hash', ref);
  git('branch', '-m', 'main', 'trunk');
  git('update-ref', 'refs/tags/refs/heads/main', tip);
  assert.throws(() => git('show-ref', '--verify', 'refs/heads/main'));
  const before = snapshot();
  const preview = run('--dry-run', '--no-github');
  assert.deepEqual(snapshot(), before);
  const applied = run('--apply', '--no-github');
  assert.ok(fs.existsSync(dir));
  assert.equal(git('show-ref', '--verify', '--hash', ref), tip);
  assert.deepEqual(snapshot(), before);
  for (const report of [preview, applied]) {
    assert.equal(report.find(i => i.name === dir)?.status, 'blocked');
    assert.equal(report.find(i => i.name === ref)?.status, 'blocked');
  }
});

for (const scenario of ['symbolic main', 'packed main with loose Main']) {
  test(`blocks cleanup with ${scenario} pointing to an unmerged worker`, t => {
    const { git, add, base, run, snapshot } = fixture(t);
    const dir = add('wrk_unmerged');
    const ref = 'refs/heads/ws/wrk_unmerged';
    git('-C', dir, 'commit', '-qm', 'undelivered', '--allow-empty');
    const tip = git('-C', dir, 'rev-parse', 'HEAD');
    git('switch', '-qc', 'trunk');
    if (scenario === 'symbolic main') {
      git('symbolic-ref', 'refs/heads/main', ref);
      assert.equal(git('symbolic-ref', 'refs/heads/main'), ref);
    } else {
      git('pack-refs', '--all');
      git('update-ref', 'refs/heads/Main', tip);
      const heads = git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n');
      assert.ok(heads.includes(`refs/heads/main ${base}`));
      assert.ok(heads.includes(`refs/heads/Main ${tip}`));
    }
    const before = snapshot();
    const preview = run('--dry-run', '--no-github');
    assert.deepEqual(snapshot(), before);
    const applied = run('--apply', '--no-github');
    assert.ok(fs.existsSync(dir));
    assert.equal(git('show-ref', '--verify', '--hash', ref), tip);
    assert.deepEqual(snapshot(), before);
    for (const report of [preview, applied]) {
      assert.equal(report.find(i => i.name === dir)?.status, 'blocked');
      const branch = report.find(i => i.name === ref)!;
      assert.equal(branch.status, 'blocked');
      assert.match(branch.reason, /refs\/heads\/main/);
    }
  });
}

test('rejects symlink substitution, outside or locked checkouts, legacy and orphan branches', t => {
  const { tmp, root, git, add, run, snapshot } = fixture(t);
  const dir = add('wrk_link');
  const moved = path.join(tmp, 'outside');
  fs.renameSync(dir, moved);
  fs.symlinkSync(moved, dir);
  const locked = add('wrk_locked');
  git('worktree', 'lock', locked);
  add('wrk_elsewhere', {}, false);
  git('worktree', 'add', '-q', path.join(tmp, 'manual'), 'ws/wrk_elsewhere');
  add('wrk_legacy', { baseCommit: undefined }, false);
  git('branch', 'ws/wrk_unknown');
  fs.mkdirSync(path.join(add('wrk_empty'), 'untracked-empty'));
  const before = snapshot();
  const report = run('--apply');
  assert.ok(report.every(i => i.status === 'blocked'));
  assert.deepEqual(snapshot(), before);
  assert.ok(fs.lstatSync(dir).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(moved, '.gitignore')));
  assert.equal(git('rev-parse', '--show-toplevel'), root);
});

test('backs up merged branches for recovery and never overwrites a conflicting backup', t => {
  const { base, git, add, run } = fixture(t);
  git('commit', '-qm', 'delivered', '--allow-empty');
  const delivered = git('rev-parse', 'HEAD');
  add('wrk_merged', {}, false);
  add('wrk_conflict', {}, false);
  git('update-ref', 'refs/workstream-backup/ws/wrk_conflict', base);
  git('commit', '-qm', 'later', '--allow-empty');
  const main = git('rev-parse', 'HEAD');
  const items = run('--apply', '--no-github');
  const removed = items.find(i => i.status === 'removed')!;
  assert.equal(removed.name, 'refs/heads/ws/wrk_merged');
  assert.equal(git('branch', '--list', 'ws/wrk_merged'), '');
  git('branch', 'ws/wrk_merged', removed.backup!);
  assert.equal(git('rev-parse', 'ws/wrk_merged'), delivered);
  assert.equal(git('rev-parse', 'ws/wrk_conflict'), delivered);
  assert.equal(git('rev-parse', 'refs/workstream-backup/ws/wrk_conflict'), base);
  assert.equal(git('rev-parse', 'main'), main);
});

test('preserves case-colliding branches and the checkout of ws/WRK_abcdef01', t => {
  const { tmp, git, base, add, run, snapshot } = fixture(t);
  add('wrk_abcdef01', {}, false);
  git('pack-refs', '--all');
  const other = path.join(tmp, 'other');
  const upper = 'refs/heads/ws/WRK_abcdef01';
  git('update-ref', upper, base);
  git('worktree', 'add', '-q', other, 'ws/WRK_abcdef01');
  for (const attached of [true, false]) {
    if (!attached) git('-C', other, 'switch', '-q', '--detach');
    const before = snapshot();
    const reports = [run('--dry-run'), run('--apply')];
    assert.deepEqual(snapshot(), before);
    assert.equal(git('-C', other, 'rev-parse', 'HEAD'), base);
    if (attached) assert.equal(git('-C', other, 'symbolic-ref', 'HEAD'), upper);
    for (const report of reports) {
      const branches = report.filter(i => i.kind === 'branch');
      assert.equal(branches.length, 2);
      assert.ok(branches.every(i => i.status === 'blocked'));
    }
  }
});

test('protects a branch while another worktree has detached HEAD for a paused rebase', t => {
  const { tmp, git, add, run, snapshot } = fixture(t);
  git('commit', '-qm', 'delivered', '--allow-empty');
  add('wrk_rebase', {}, false);
  const other = path.join(tmp, 'other checkout');
  git('worktree', 'add', '-q', other, 'ws/wrk_rebase');
  assert.throws(() => git('-C', other, 'rebase', '--exec', 'false', 'HEAD~1'));
  const admin = git('-C', other, 'rev-parse', '--absolute-git-dir');
  assert.equal(git('-C', other, 'branch', '--show-current'), '');
  assert.equal(fs.readFileSync(path.join(admin, 'rebase-merge/head-name'), 'utf8').trim(),
    'refs/heads/ws/wrk_rebase');
  const before = snapshot();
  const preview = run('--dry-run');
  const applied = run('--apply');
  assert.deepEqual(snapshot(), before);
  for (const report of [preview, applied]) {
    const branch = report.find(i => i.name === 'refs/heads/ws/wrk_rebase')!;
    assert.equal(branch.status, 'blocked');
    assert.match(branch.reason, /rebase/);
  }
  git('-C', other, 'rebase', '--continue');
  assert.equal(git('-C', other, 'branch', '--show-current'), 'ws/wrk_rebase');
});

test('blocks bisect, ambiguous Git operations and unreadable state in other checkouts', t => {
  const { tmp, git, add, run, snapshot } = fixture(t);
  add('wrk_busy', {}, false);
  const other = path.join(tmp, 'detached');
  git('worktree', 'add', '-q', '--detach', other);
  const admin = git('-C', other, 'rev-parse', '--absolute-git-dir');
  const before = snapshot();
  for (const marker of ['BISECT_START', 'BISECT_LOG', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    const file = path.join(admin, marker);
    fs.writeFileSync(file, marker === 'BISECT_START' ? 'ws/wrk_busy\n' : git('rev-parse', 'HEAD'));
    assert.equal(run('--apply').find(i => i.kind === 'branch')!.status, 'blocked', marker);
    fs.unlinkSync(file);
  }
  fs.mkdirSync(path.join(admin, 'rebase-apply'));
  fs.symlinkSync('missing', path.join(admin, 'rebase-apply/head-name'));
  assert.equal(run('--apply').find(i => i.kind === 'branch')!.status, 'blocked');
  assert.deepEqual(snapshot(), before);
});

test('rechecks the primary gitdir for a rebase started after the branch backup', t => {
  const { git, add, base, shim, invoke } = fixture(t);
  add('wrk_late', {}, false);
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  shim('git', `
if [ "$1" = update-ref ] && [ "$3" = refs/workstream-backup/ws/wrk_late ]; then
  "${real}" "$@"
  mkdir .git/rebase-apply
  echo refs/heads/ws/wrk_late > .git/rebase-apply/head-name
  exit 0
fi
exec "${real}" "$@"
`);
  const result = invoke('--apply');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /rebase-apply/);
  assert.equal(git('rev-parse', 'refs/heads/ws/wrk_late'), base);
  assert.equal(git('rev-parse', 'refs/workstream-backup/ws/wrk_late'), base);
});

test('--no-github keeps tracking refs without calling gh or git ls-remote in either mode', t => {
  const { tmp, git, add, base, run, shim, snapshot } = fixture(t);
  git('remote', 'add', 'origin', 'git@github.com:owner/project.git');
  git('update-ref', 'refs/remotes/origin/ws/stale', base);
  add('wrk_local', {}, false);
  const tip = git('commit-tree', 'HEAD^{tree}', '-p', base, '-m', 'undelivered');
  git('update-ref', 'refs/heads/ws/wrk_local', tip);
  const log = path.join(tmp, 'remote-calls');
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  shim('gh', `echo gh >> "${log}"; exit 1`);
  shim('git', `
for arg do
  if [ "$arg" = ls-remote ]; then echo ls-remote >> "${log}"; exit 1; fi
done
exec "${real}" "$@"
`);
  const before = snapshot();
  for (const mode of ['--dry-run', '--apply']) {
    const items = run(mode, '--no-github');
    assert.equal(items.length, 2);
    assert.ok(items.every(i => i.status === 'blocked'));
    assert.deepEqual(snapshot(), before);
  }
  assert.ok(!fs.existsSync(log), 'unexpected gh or ls-remote invocation');
});

test('preserves case-colliding tracking refs and differently cased live remote heads', t => {
  const { tmp, git, base, run, snapshot } = fixture(t);
  const remote = path.join(tmp, 'origin.git');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  const prefix = 'refs/remotes/origin/ws/';
  for (const id of ['live', 'gone', 'remoteonly']) git('update-ref', prefix + id, base);
  git('pack-refs', '--all');
  git('push', '-q', 'origin', 'HEAD:refs/heads/ws/Live');
  git('update-ref', prefix + 'Gone', base);
  git('-C', remote, 'update-ref', 'refs/heads/WS/RemoteOnly', base);
  const before = snapshot();
  const live = git('ls-remote', '--heads', 'origin');
  assert.match(live, /refs\/heads\/ws\/Live/);
  const reports = [run('--dry-run'), run('--apply')];
  assert.deepEqual(snapshot(), before);
  assert.equal(git('ls-remote', '--heads', 'origin'), live);
  for (const report of reports) {
    assert.equal(report.length, 5);
    assert.ok(report.every(i => i.status === 'blocked'));
  }
});

test('only drops stale origin/ws tracking refs after a successful live comparison', t => {
  const { tmp, git, base, run, snapshot } = fixture(t);
  const remote = path.join(tmp, 'origin.git');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'HEAD:refs/heads/ws/live');
  for (const name of ['origin/ws/gone', 'origin/other', 'other/ws/gone']) {
    git('update-ref', 'refs/remotes/' + name, base);
  }
  git('symbolic-ref', 'refs/remotes/origin/ws/alias', 'refs/heads/main');
  git('pack-refs', '--all');
  const before = snapshot();
  const live = git('ls-remote', '--heads', 'origin');
  assert.deepEqual(run('--dry-run').filter(i => i.status === 'eligible').map(i => i.name),
    ['refs/remotes/origin/ws/gone']);
  assert.deepEqual(snapshot(), before);
  git('remote', 'set-url', 'origin', remote + '.missing');
  assert.ok(run('--apply').every(i => i.status === 'blocked'));
  assert.deepEqual(snapshot(), before);
  git('remote', 'set-url', 'origin', remote);
  assert.deepEqual(run('--apply').filter(i => i.status === 'removed').map(i => i.name),
    ['refs/remotes/origin/ws/gone']);
  assert.equal(git('ls-remote', '--heads', 'origin'), live);
  assert.equal(git('for-each-ref', 'refs/remotes/origin/ws/gone'), '');
  for (const name of ['origin/ws/live', 'origin/other', 'other/ws/gone', 'origin/ws/alias', 'main']) {
    assert.equal(git('rev-parse', name), base);
  }
});

test('requires owner-scoped merged PR evidence with same repo, exact tip and reachable merge', t => {
  const { tmp, git, add, base, shim, run } = fixture(t);
  git('remote', 'add', 'origin', 'git@github.com:owner/project.git');
  const tip = git('commit-tree', 'HEAD^{tree}', '-p', base, '-m', 'squashed');
  const rows = [];
  for (const id of ['wrk_exact', 'wrk_fork', 'wrk_advanced', 'wrk_unreachable']) {
    add(id, {}, false);
    git('update-ref', 'refs/heads/ws/' + id, tip);
    rows.push(['1', id === 'wrk_fork' ? 'fork/project' : 'owner/project', 'ws/' + id,
      id === 'wrk_advanced' ? base : tip, 'owner/project', 'main', id === 'wrk_unreachable' ? tip : base].join('\t'));
  }
  const log = path.join(tmp, 'calls');
  shim('gh', `
echo "$*" >> "${log}"
if [ "$*" = 'auth token -u owner' ]; then echo scoped; exit 0; fi
[ "$1" = api ] && [ "$GH_TOKEN" = scoped ] || exit 2
cat <<'DATA'
${rows.join('\n')}
DATA
`);
  assert.ok(run('--apply', '--no-github').every(i => i.status === 'blocked'));
  assert.ok(!fs.existsSync(log));
  const report = run('--apply');
  assert.deepEqual(report.filter(i => i.status === 'removed').map(i => i.name), ['refs/heads/ws/wrk_exact']);
  assert.equal(git('rev-parse', 'refs/workstream-backup/ws/wrk_exact'), tip);
  assert.match(fs.readFileSync(log, 'utf8'), /^auth token -u owner\napi .*--paginate .*merged_at/);
});

test('a failed worktree removal never falls through to branch deletion', t => {
  const { git, add, shim, invoke, base } = fixture(t);
  const dir = add('wrk_fail');
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  shim('git', `
if [ "$1" = worktree ] && [ "$2" = remove ]; then exit 17; fi
exec "${real}" "$@"
`);
  const result = invoke('--apply');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /failed \(17\)/);
  assert.ok(fs.existsSync(dir));
  assert.equal(git('rev-parse', 'ws/wrk_fail'), base);
});

test('conditional deletion preserves a branch advanced after the final checks', t => {
  const { git, add, shim, invoke, base } = fixture(t);
  add('wrk_race', {}, false);
  const next = git('commit-tree', 'HEAD^{tree}', '-p', base, '-m', 'concurrent update');
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  shim('git', `
if [ "$1" = update-ref ] && [ "$3" = -d ]; then
  "${real}" update-ref refs/heads/ws/wrk_race "${next}"
fi
exec "${real}" "$@"
`);
  const result = invoke('--apply');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /update-ref failed/);
  assert.equal(git('rev-parse', 'ws/wrk_race'), next);
  assert.equal(git('rev-parse', 'refs/workstream-backup/ws/wrk_race'), base);
});
