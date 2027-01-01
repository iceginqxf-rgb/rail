import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { GitHubProjectSync, parseProjectListJson } from '../../core/server/github/github-sync.js';
import { WorkstreamStore } from '../../core/server/storage.js';

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-ghproj-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('parseProjectListJson', () => {
  it('parses the real `{ projects, totalCount }` object shape emitted by gh', () => {
    const raw = JSON.stringify({
      projects: [
        { number: 3, title: 'Roadmap', url: 'https://github.com/users/acme/projects/3', closed: false },
        { number: 5, title: 'Backlog', url: 'https://github.com/users/acme/projects/5', closed: false },
      ],
      totalCount: 2,
    });
    const projects = parseProjectListJson(raw);
    assert.equal(projects.length, 2);
    assert.deepEqual(
      projects.map((p) => [p.number, p.title, p.url]),
      [
        [3, 'Roadmap', 'https://github.com/users/acme/projects/3'],
        [5, 'Backlog', 'https://github.com/users/acme/projects/5'],
      ]
    );
    assert.ok(projects.every((p) => p.closed === false));
  });

  it('still accepts the legacy bare array shape', () => {
    const raw = JSON.stringify([
      { number: 1, title: 'Alpha', url: 'https://github.com/users/acme/projects/1', closed: false },
    ]);
    const projects = parseProjectListJson(raw);
    assert.equal(projects.length, 1);
    assert.equal(projects[0].title, 'Alpha');
  });

  it('filters out closed projects in both shapes', () => {
    const obj = parseProjectListJson(
      JSON.stringify({
        projects: [
          { number: 1, title: 'Open one', url: 'u1', closed: false },
          { number: 2, title: 'Closed one', url: 'u2', closed: true },
        ],
        totalCount: 2,
      })
    );
    assert.deepEqual(obj.map((p) => p.number), [1]);

    const arr = parseProjectListJson(JSON.stringify([{ number: 2, title: 'Closed one', url: 'u2', closed: true }]));
    assert.equal(arr.length, 0);
  });

  it('returns an empty list for invalid JSON or unexpected shapes', () => {
    assert.deepEqual(parseProjectListJson('not json at all'), []);
    assert.deepEqual(parseProjectListJson(''), []);
    assert.deepEqual(parseProjectListJson('{"totalCount": 0}'), []);
    assert.deepEqual(parseProjectListJson('42'), []);
    assert.deepEqual(parseProjectListJson('null'), []);
  });

  it('skips entries missing a numeric number or a non-empty title', () => {
    const projects = parseProjectListJson(
      JSON.stringify({
        projects: [
          { number: 1, title: 'Keep', url: 'u1' },
          { number: '2', title: 'Bad number', url: 'u2' },
          { number: 3, url: 'u3' },
          { number: 4, title: '', url: 'u4' },
          null,
          'junk',
        ],
        totalCount: 6,
      })
    );
    assert.deepEqual(projects.map((p) => p.number), [1]);
  });
});

describe('listRepoProjects', () => {
  type Handler = (args: string[]) => string;

  async function list(
    handler: Handler,
    detected: { owner: string; repo: string } | null = { owner: 'acme', repo: 'widget' }
  ): Promise<{ owner: string | null; repo: string | null; projects: Array<{ number: number; title: string; url: string }>; calls: string[] }> {
    const calls: string[] = [];
    let result: Awaited<ReturnType<GitHubProjectSync['listRepoProjects']>> = { owner: null, repo: null, projects: [] };
    await withTempDir((dir) => {
      const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
      const sync = new GitHubProjectSync(store);
      (sync as unknown as { detectRepo: () => Promise<{ owner: string; repo: string } | null> }).detectRepo = async () =>
        detected;
      (sync as unknown as { runGh: (args: string[], owner?: string) => Promise<string> }).runGh = async (args) => {
        calls.push(args.join(' '));
        return handler(args);
      };
      return sync.listRepoProjects().then((r) => {
        result = r;
      });
    });
    return { ...result, calls };
  }

  for (const origin of [null, { owner: 'other', repo: 'fork' }]) {
    it(`reconnects the previous repository and board owner with ${origin ? 'a different' : 'no'} origin`, async () => {
      await withTempDir(async dir => {
        const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
        store.bindGitHubProject({ enabled: true, owner: 'repo-owner', repo: 'demo', projectOwner: 'team',
          projectId: 'P1', projectNumber: 7, autoSyncOnTaskUpdate: true });
        const sync = new GitHubProjectSync(store);
        await sync.unbindProject();
        const unbound = store.getState().githubProject;
        assert.equal(unbound.previousRepo, 'repo-owner/demo');
        assert.equal(unbound.projectOwner, 'team');
        assert.equal(unbound.projectId, 'P1');
        sync.detectRepo = async () => origin;
        const calls: string[][] = [];
        let id = 'P2';
        (sync as unknown as { runGh(args: string[]): Promise<string> }).runGh = async args => {
          calls.push(args);
          if (args.join(' ').includes('repository(owner:')) {
            return JSON.stringify({ data: { repository: { projectsV2: { nodes: [
              { id: 'P2', number: 7, title: 'Fork', url: 'https://github.com/users/other/projects/7' },
              { id: 'P1', number: 7, title: 'Original', url: 'https://github.com/orgs/team/projects/7' }
            ] } } } });
          }
          return JSON.stringify({ data: { user: { projectV2: { id, title: 'Original',
            statusField: { id: 'S', options: [{ id: 'T', name: 'Todo' }] } } } } });
        };
        const list = await sync.listRepoProjects();
        assert.deepEqual([list.owner, list.repo, list.projects.map(p => p.title)], ['repo-owner', 'demo', ['Original']]);
        assert.ok(calls[0].includes('owner=repo-owner') && calls[0].includes('name=demo'));
        await assert.rejects(sync.bindProject({ projectNumber: 7 }), /identity changed/);
        assert.deepEqual(store.getState().githubProject, unbound);
        id = 'P1';
        const restored = await sync.bindProject({ projectNumber: 7 });
        assert.ok(calls.slice(1).every(args => args.includes('owner=team') && args.includes('number=7')));
        assert.deepEqual([restored.owner, restored.repo, restored.projectOwner, restored.projectId, restored.previousRepo],
          ['repo-owner', 'demo', 'team', 'P1', undefined]);
      });
    });
  }

  it('queries only the linked boards of the detected repository and excludes closed boards', async () => {
    const result = await list(() => JSON.stringify({ data: { repository: { projectsV2: { nodes: [
      { number: 2, title: 'Repo board', closed: false },
      { number: 7, title: 'Only here', closed: false },
      { number: 8, title: 'Closed', closed: true },
    ] } } } }));
    assert.deepEqual(result.projects.map(p => p.number), [2, 7]);
    assert.equal(result.calls.length, 1);
    assert.match(result.calls[0], /^api graphql .*repository\(owner: .*owner=acme .*name=widget/);
  });

  for (const [reason, handler] of [
    ['GraphQL failure', () => { throw new Error('unavailable'); }],
    ['malformed response', () => 'invalid json'],
    ['missing repository', () => JSON.stringify({ data: { repository: null } })],
    ['empty list', () => JSON.stringify({ data: { repository: { projectsV2: { nodes: [] } } } })],
  ] as const) {
    it(`never falls back to an account scan on ${reason}`, async () => {
      const result = await list(handler);
      assert.deepEqual(result.projects, []);
      assert.equal(result.calls.length, 1);
      assert.match(result.calls[0], /^api graphql /);
    });
  }

  it('returns no owner when neither an argument nor a repo remote is available', async () => {
    const result = await list(() => '', null);
    assert.equal(result.owner, null);
    assert.equal(result.projects.length, 0);
    assert.equal(result.calls.length, 0);
  });
});
