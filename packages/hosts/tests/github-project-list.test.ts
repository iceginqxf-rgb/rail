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

  const objectShape = JSON.stringify({
    projects: [
      { number: 1, title: 'Team board', url: 'https://github.com/users/acme/projects/1', closed: false },
      { number: 2, title: 'Repo board', url: 'https://github.com/users/acme/projects/2', closed: false },
      { number: 9, title: 'Old board', url: 'https://github.com/users/acme/projects/9', closed: true },
    ],
    totalCount: 3,
  });

  it('lists projects from the real object shape and drops closed ones', async () => {
    const result = await list((args) => {
      if (args[0] === 'project') return objectShape;
      return JSON.stringify({ data: { repository: { projectsV2: { nodes: [] } } } });
    });
    assert.equal(result.owner, 'acme');
    assert.equal(result.repo, 'widget');
    assert.deepEqual(
      result.projects.map((p) => p.number),
      [1, 2]
    );
  });

  it('pins repository-linked projects first, deduped against the owner list', async () => {
    const result = await list((args) => {
      if (args[0] === 'project') return objectShape;
      return JSON.stringify({
        data: {
          repository: {
            projectsV2: {
              nodes: [
                { number: 2, title: 'Repo board', url: 'https://github.com/users/acme/projects/2', closed: false },
                { number: 7, title: 'Only here', url: 'https://github.com/users/acme/projects/7', closed: false },
                { number: 8, title: 'Linked but closed', url: 'https://github.com/users/acme/projects/8', closed: true },
              ],
            },
          },
        },
      });
    });
    assert.deepEqual(
      result.projects.map((p) => p.number),
      [2, 7, 1]
    );
  });

  it('gracefully falls back to the owner list when the GraphQL query fails', async () => {
    const result = await list((args) => {
      if (args[0] === 'project') return objectShape;
      throw Object.assign(new Error('Command failed: gh api graphql'), { stderr: 'GraphQL: boom' });
    });
    assert.deepEqual(
      result.projects.map((p) => p.number),
      [1, 2]
    );
  });

  it('never returns an empty list just because the repository has no projects', async () => {
    const result = await list((args) => {
      if (args[0] === 'project') return objectShape;
      return JSON.stringify({ data: { repository: null } });
    });
    assert.deepEqual(
      result.projects.map((p) => p.number),
      [1, 2]
    );
  });

  it('returns an empty project list when gh project list itself fails', async () => {
    const result = await list(() => {
      throw Object.assign(new Error('Command failed: gh project list'), { stderr: 'gh: auth required' });
    });
    assert.equal(result.projects.length, 0);
    assert.equal(result.owner, 'acme');
  });

  it('returns no owner when neither an argument nor a repo remote is available', async () => {
    const result = await list(() => objectShape, null);
    assert.equal(result.owner, null);
    assert.equal(result.projects.length, 0);
    assert.equal(result.calls.length, 0);
  });
});
