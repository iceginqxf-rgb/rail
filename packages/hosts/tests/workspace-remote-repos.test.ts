import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  listLocalWorkspaceRepos,
  listWorkspaceRepos,
  manifestPathFor,
  readWorkspaceManifest,
  repoAbsolutePath,
  resolveTargetRepo,
  resolveWorkerRepoRoot,
  writeWorkspaceManifest,
} from '../../core/server/workstreams.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

describe('remote-only workspace repos and manifest compatibility', () => {
  it('round-trips color and remote github metadata while separating local and remote repos', (t) => {
    const root = makeDir('ws-remote-repos-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(root, { recursive: true });
    execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'ignore' });

    writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Remote',
      icon: 'terminal',
      color: 'teal',
      repos: [
        {
          id: 'local',
          name: 'local',
          path: '.',
          github: { owner: 'acme', repo: 'local', remoteUrl: 'git@github.com:acme/local.git' },
        },
        {
          id: 'org-api',
          name: 'api',
          github: {
            owner: 'org-a',
            repo: 'api',
            accountLogin: 'alice',
            provider: 'github',
          },
        },
      ],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default',
        name: 'Core',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });

    const stored = JSON.parse(fs.readFileSync(manifestPathFor(root), 'utf8')) as Record<string, unknown>;
    assert.equal(stored.schemaVersion, 2);
    assert.equal(stored.color, 'teal');
    const rawRepos = stored.repos as Array<Record<string, unknown>>;
    assert.equal(rawRepos[1].path, undefined);
    assert.deepEqual(rawRepos[1].github, {
      owner: 'org-a',
      repo: 'api',
      accountLogin: 'alice',
      provider: 'github',
    });

    const manifest = readWorkspaceManifest(root);
    assert.ok(manifest);
    assert.equal(manifest.color, 'teal');
    assert.equal(manifest.repos.length, 2);
    assert.equal(manifest.repos[1].path, undefined);
    assert.deepEqual(manifest.repos[1].github, {
      owner: 'org-a',
      repo: 'api',
      accountLogin: 'alice',
      provider: 'github',
    });

    assert.deepEqual(listWorkspaceRepos(root).map((repo) => repo.id), ['local', 'org-api']);
    assert.deepEqual(listLocalWorkspaceRepos(root).map((repo) => repo.id), ['local']);
    assert.equal(repoAbsolutePath(root, listLocalWorkspaceRepos(root)[0]), root);
    assert.throws(
      () => repoAbsolutePath(root, listWorkspaceRepos(root)[1]),
      /linked remotely only and has no local checkout/i
    );

    // Rewriting the normalized manifest must not drop extension metadata or color.
    writeWorkspaceManifest(root, manifest);
    const rewritten = JSON.parse(fs.readFileSync(manifestPathFor(root), 'utf8')) as Record<string, unknown>;
    assert.equal(rewritten.color, 'teal');
    assert.deepEqual((rewritten.repos as Array<Record<string, unknown>>)[1].github, {
      owner: 'org-a',
      repo: 'api',
      accountLogin: 'alice',
      provider: 'github',
    });
  });

  it('dispatches only to local checkouts and rejects explicit remote-only targets', (t) => {
    const root = makeDir('ws-remote-target-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(path.join(root, 'local'), { recursive: true });
    execFileSync('git', ['-C', path.join(root, 'local'), 'init', '-q'], { stdio: 'ignore' });

    writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Mixed',
      repos: [
        { id: 'local', name: 'local', path: 'local' },
        {
          id: 'org-api',
          name: 'api',
          github: { owner: 'org-a', repo: 'api', accountLogin: 'alice', provider: 'github' },
        },
      ],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default',
        name: 'Core',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });

    // A single local checkout resolves without forcing the caller to skip the remote link.
    const resolved = resolveTargetRepo(root, undefined);
    assert.equal(resolved.direct, false);
    assert.equal(resolved.repo?.id, 'local');
    assert.equal(resolved.repoRoot, path.join(root, 'local'));
    assert.deepEqual(resolved.availableRepos.map((repo) => repo.id), ['local']);

    assert.throws(
      () => resolveTargetRepo(root, 'org-api'),
      /linked remotely only and has no local checkout/i
    );
    assert.throws(
      () => resolveTargetRepo(root, 'org-a/api'),
      /linked remotely only and has no local checkout/i
    );
    assert.equal(resolveWorkerRepoRoot(root, 'local'), path.join(root, 'local'));
    assert.throws(
      () => resolveWorkerRepoRoot(root, 'org-api'),
      /linked remotely only and has no local checkout/i
    );
  });
});
