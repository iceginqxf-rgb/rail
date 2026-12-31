import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { listRegisteredHosts } from '../../core/server/host-types.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { TaskSource, WorkstreamBrief, WorkerTranscript, WorkstreamSnapshot as ServerSnapshot } from '../../core/server/types.js';
import { SkillApprovals } from '../../core/server/workers/skill-approvals.js';
import type { WorkstreamSnapshot as UiSnapshot } from '../../ui/types.js';
import { hostName, hostProvider } from '../../ui/utils/orchestrator-messages.js';

// The producer must satisfy both sidebars. UI projections need not reconstruct server records.
type SidebarInput<T extends UiSnapshot> = T;
type Snapshot = SidebarInput<ServerSnapshot>;

function seedRun(store: WorkstreamStore, title: string) {
  const task = store.createTask({ title });
  const workerId = `wrk_${task.id}`;
  store.saveWorkerMeta({
    workerId, taskId: task.id, taskSource: task.taskSource, title, role: 'implementation',
    provider: 'codex', model: 'm', reasoningEffort: 'low', status: 'completed',
    orchestratorNotified: true, createdAt: task.createdAt, updatedAt: task.createdAt,
  });
  return { taskId: task.id, workerId };
}

function dropSource(file: string) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete record.taskSource;
  fs.writeFileSync(file, JSON.stringify(record));
}

function assertSource(snap: Snapshot, source: TaskSource, { taskId, workerId }: ReturnType<typeof seedRun>) {
  assert.equal(snap.state.taskSource, source);
  assert.equal(snap.state.githubProject.enabled, source === 'github_project');
  assert.deepEqual(snap.tasks.map(t => [t.id, t.taskSource]), [[taskId, source]]);
  assert.deepEqual(snap.workers.map(w => [w.workerId, w.taskId, w.taskSource]), [[workerId, taskId, source]]);
}

for (const descriptor of listRegisteredHosts()) {
  const { id: host, uiTier, nativeProvider, profilesFile } = descriptor;
  const picker = descriptor.workspaceMode === 'picker';
  const hasResource = uiTier === 'shared-web' && !picker;
  it(`${host} serves compatible snapshots across binding and source changes`, async t => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-snapshot-')));
    const workspaceRoot = path.join(home, 'project');
    const pluginDataDir = path.join(home, 'data');
    const client = new Client({ name: 'snapshot-contract', version: '0.0.0' });
    t.after(async () => {
      await client.close();
      fs.rmSync(home, { recursive: true, force: true });
    });
    const transport = (project?: string) => new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
      cwd: home,
      env: {
        ...(picker && { WORKSTREAM_EXPOSE_APP_TOOLS: '1' }),
        WORKSTREAM_UI_HTML: path.resolve(import.meta.dirname, '../../ui/index.html'),
        HOME: home, WORKSTREAM_DATA_DIR: pluginDataDir, PLUGIN_DATA: pluginDataDir, WORKSTREAM_HOST: host,
        ...(project && { WORKSTREAM_PROJECT_DIR: project }),
      },
    });
    await client.connect(transport(workspaceRoot));
    await t.test('chooses the UI tier independently of the session directory', async () => {
      const unbound = new Client({ name: 'no-directory', version: '0.0.0' });
      try {
        await unbound.connect(transport());
        for (const session of [client, unbound]) {
          const open = (await session.listTools()).tools.find(tool => tool.name === 'open_workstream');
          assert.ok(open);
          const ui = open._meta?.ui as { resourceUri?: string } | undefined;
          assert.equal(ui?.resourceUri, hasResource ? 'ui://workstream/app.html' : undefined);
          assert.equal(Boolean(session.getServerCapabilities()?.resources), hasResource);
          if (!ui?.resourceUri) continue;
          const [resource] = (await session.listResources()).resources;
          const [content] = (await session.readResource({ uri: ui.resourceUri })).contents;
          assert.ok('text' in content);
          if (host === 'codex') assert.match(content.text, /<html data-workstream-host="codex"/);
          else assert.equal(content.text, fs.readFileSync(path.resolve(import.meta.dirname, '../../ui/index.html'), 'utf8'));
          if (host === 'codex') {
            assert.deepEqual(open._meta?.['openai/ui'], { entrypoints: [{ type: 'thread' }] });
            for (const meta of [resource._meta, content._meta]) {
              assert.deepEqual(meta?.ui, { prefersBorder: false });
              assert.equal(meta?.['openai/widgetShowCodexWidgetInline'], true);
            }
            assert.doesNotMatch(JSON.stringify([open._meta, resource._meta, content._meta]), /com\.google\.antigravity/);
          } else {
            assert.deepEqual(open._meta?.['com.google.antigravity/ui'], {
              entrypoints: [{ type: 'aux_pane', title: 'Workstream', hideFloatingComposer: true }],
            });
            assert.deepEqual(resource._meta, { ui: { prefersBorder: false } });
            assert.equal(content._meta, undefined);
          }
        }
      } finally {
        await unbound.close();
      }
    });

    async function call(name: string, args: Record<string, unknown> = { workspaceRoot }) {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, `${name} ${JSON.stringify(result.content)}`);
      return result;
    }
    async function snapshot(args?: Record<string, unknown>) {
      const result = await call('app_get_snapshot', args);
      const snap = result.structuredContent as unknown as Snapshot;
      assert.equal(snap.host, host);
      return snap;
    }

    await t.test('returns an empty snapshot without a project', async () => {
      const empty = (await call('open_workstream', {})).structuredContent as unknown as WorkstreamBrief;
      assert.equal(empty.pickerState?.bindingVersion, picker ? 0 : undefined);
      assert.equal(empty.state.workspaceRoot, '');
      assert.equal(empty.state.initialized, false);
      assert.equal(empty.state.taskSource, 'native');
      assert.deepEqual(empty.activeTasks, []);
      assert.deepEqual(empty.workers.active, []);
      assert.equal(empty.pendingQuestionsTotal, 0);
      assert.ok(!('detectedClis' in empty));
      const full = (await client.callTool({ name: 'app_get_snapshot', arguments: {} })).structuredContent as Snapshot;
      assert.deepEqual(full.tasks, []);
      assert.deepEqual(full.workers, []);
      assert.deepEqual(full.pendingQuestions, []);
      assert.ok(Array.isArray(full.detectedClis));
    });

    await t.test('拒绝插件缓存和指向缓存的符号链接，不创建项目或改写绑定', async () => {
      const cache = path.join(home, '.codex/plugins/cache/local/plugin/1.0');
      const alias = path.join(home, 'alias');
      fs.mkdirSync(cache, { recursive: true });
      fs.symlinkSync(cache, alias, 'dir');
      for (const root of [cache, alias, path.join(alias, 'new'), path.join(home, '.claude/plugins/cache/other')]) {
        if (picker) {
          const result = await client.callTool({ name: 'open_workstream', arguments: { workspaceRoot: root } });
          assert.equal(result.isError, true);
          assert.equal((result.structuredContent as { code: string }).code, 'invalid_workspace');
          assert.equal(fs.existsSync(path.join(root, '.workstream')), false);
          continue;
        }
        const result = await call('open_workstream', { workspaceRoot: root });
        const brief = result.structuredContent as WorkstreamBrief;
        assert.ok(brief.board);
        assert.ok(!('detectedClis' in brief));
        assert.match(JSON.stringify(result.content), /插件缓存目录.*真实仓库路径.*workspaceRoot/);
        assert.equal((result.structuredContent as Snapshot).workspaceBlockedReason, 'non_project_dir');
        assert.equal(fs.existsSync(path.join(root, '.workstream')), false);
      }
      for (const name of ['app_get_snapshot', 'app_init_workstream']) {
        if (picker) {
          assert.equal((await client.callTool({ name, arguments: { workspaceRoot: alias } })).isError, true);
          continue;
        }
        const result = await call(name, { workspaceRoot: alias });
        assert.equal((result.structuredContent as Snapshot).workspaceBlockedReason, 'non_project_dir');
      }
      const error = await client.callTool({ name: 'create_task', arguments: { workspaceRoot: cache, title: '测试' } });
      assert.equal(error.isError, true);
      assert.match(JSON.stringify(error.content), picker ? /select_project/ : /插件缓存目录/);
      assert.equal(fs.existsSync(path.join(cache, '.workstream')), false);
      const empty = (await call('open_workstream', {})).structuredContent as unknown as WorkstreamBrief;
      assert.equal(empty.state.workspaceRoot, '');
    });

    if (picker) {
      execFileSync('git', ['init', '-q', workspaceRoot]);
      await call('select_project');
    }
    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir });
    store.initializeProject();
    const native = seedRun(store, 'local');

    await t.test('uses the registered identity, native provider and project settings', async () => {
      assert.equal(hostName(host), descriptor.displayName);
      assert.equal(hostProvider(host), descriptor.brand);
      const snap = await snapshot({});
      assert.equal(snap.state.workspaceRoot, workspaceRoot);
      assert.deepEqual(snap.detectedClis.filter(cli => cli.native).map(cli => cli.provider),
        nativeProvider ? [nativeProvider] : []);
      await call('app_update_worker_profile', { workspaceRoot, delegationMode: 'balanced' });
      const saved = JSON.parse(fs.readFileSync(path.join(store.workstreamDir, profilesFile), 'utf8'));
      assert.equal(saved.delegationMode, 'balanced');
      if (nativeProvider) assert.equal(saved.defaultProfile.provider, nativeProvider);
      else {
        assert.ok(snap.detectedClis.some(cli => cli.provider === saved.defaultProfile.provider));
        assert.equal(snap.detectedClis.length, 5);
      }
      assert.equal((await snapshot()).profiles.delegationMode, 'balanced');
    });

    await t.test('displays Antigravity for an orchestrator event without a host', async () => {
      store.appendWorkerEvent(native.workerId, { type: 'orchestrator_brief', text: 'legacy brief' });
      const result = await call('app_get_worker_transcript', { workspaceRoot, workerId: native.workerId });
      const { transcript } = result.structuredContent as { transcript: WorkerTranscript };
      const { prompt } = transcript.rounds[0];
      assert.equal(prompt.kind, 'orchestrator');
      assert.equal(prompt.text, 'legacy brief');
      assert.equal(hostName(prompt.host), 'Antigravity');
    });

    await t.test('keeps pending skill approvals out of model tool results', async () => {
      const route = { name: 'private-skill', description: 'PRIVATE_DESCRIPTION', path: path.join(home, 'private-route.md') };
      fs.writeFileSync(route.path, '');
      new SkillApprovals(pluginDataDir, workspaceRoot).check(route, true, {
        provider: 'codex', worktreePath: workspaceRoot, taskTitle: 'local',
      });
      const card = (await snapshot()).pendingQuestions.find(q => SkillApprovals.isCard(q.id));
      assert.ok(card);
      const details = [route.name, route.description, path.basename(route.path)];
      for (const value of details) {
        assert.ok(card.questions[0].context.includes(value));
      }
      for (const name of ['open_workstream', 'list_tasks', 'list_workers']) {
        const response = JSON.stringify(await call(name));
        assert.doesNotMatch(response, /detectedClis|sharedFiles|waitingTaskIds/);
        for (const value of [card.id, ...details]) {
          assert.ok(!response.includes(value), `${name} exposed ${value}`);
        }
      }
    });

    await t.test('normalizes legacy records and exposes only the active source', async () => {
      const { githubProject } = store.getState();
      store.saveState({ githubProject: { ...githubProject, enabled: true, projectId: 'PVT_1' } });
      const board = seedRun(store, 'board');
      // Only the binding identifies the source of these legacy records.
      dropSource(store.statePath);
      dropSource(store.taskJsonPath(board.taskId));
      dropSource(path.join(store.workerRunDir(board.workerId), 'meta.json'));
      const bound = await snapshot();
      assert.equal(bound.state.workspaceRoot, workspaceRoot);
      assert.equal(bound.state.initialized, true);
      assertSource(bound, 'github_project', board);

      store.saveState({ githubProject });
      assertSource(await snapshot(), 'native', native);
    });
  });
}
