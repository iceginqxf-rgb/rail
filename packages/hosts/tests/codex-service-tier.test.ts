import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Elements } from '../claude-code/sidebar/kit';
import { drawSettings } from '../claude-code/sidebar/settings';
import { Sidebar } from '../claude-code/sidebar/sidebar';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { WorkerRunMeta } from '../../core/server/types.js';
import { CLI_ADAPTERS, invalidateCliCache } from '../../core/server/workers/adapters.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import type { WorkerStartParams } from '../../core/server/workers/types.js';
import { DICTIONARIES } from '../../ui/i18n/translate';
import { serviceTierOptions, workerProfilePatch } from '../../ui/utils/cli-models';
import { session } from './fixtures/mcp-session.js';

const codex = CLI_ADAPTERS.codex;
const profile = { provider: 'codex', model: 'm', reasoningEffort: 'high', serviceTier: 'fast' } as const;

function project(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-tier-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  return { home, store };
}

it('Codex 启动和恢复均仅在显式指定时传入带双引号的 service_tier', () => {
  for (const serviceTier of [undefined, 'fast', 'ultrafast', 'flex'] as const) {
    const params: WorkerStartParams = {
      workerId: 'wrk_test', taskId: 'TASK-1', prompt: '任务', model: 'm', reasoningEffort: 'high', serviceTier,
      worktreePath: '/repo', sharedDir: '/shared', handoffSchemaPath: '/schema', lastMessagePath: '/last', handoffOutputPath: '/output',
    };
    for (const { args } of [codex.buildStartCommand(params), codex.buildResumeCommand(params, 'session', '继续')]) {
      const configs = args.flatMap((arg, i) => arg === '-c' ? [args[i + 1]] : []);
      assert.deepEqual(configs, ['model_reasoning_effort=high', ...(serviceTier ? [`service_tier="${serviceTier}"`] : [])]);
      assert.equal(args.filter(arg => arg.startsWith('service_tier=')).length, serviceTier ? 1 : 0);
    }
  }
});

it('MCP 校验并保存默认和角色档位，切换 CLI 后清理磁盘字段，简报不含配置', async t => {
  const { home, store } = project(t);
  const { call, rpc, frameBytes } = await session(t, home, store);
  const review = { ...profile, serviceTier: 'flex' } as const;
  const save = (provider: string) => call('app_update_worker_profile', {
    defaultProfile: { ...profile, provider }, roleOverrides: { review: { ...review, provider } },
  });
  await save('codex');
  assert.deepEqual(store.resolveProfileForRole('default'), profile);
  assert.deepEqual(store.resolveProfileForRole('review'), review);
  for (const name of ['open_workstream', 'list_tasks']) {
    assert.doesNotMatch(JSON.stringify(await call(name)), /serviceTier|service_tier/);
    assert.ok(frameBytes.get(name)! < 8192);
  }
  for (const name of ['app_update_worker_profile', 'spawn_worker']) {
    const args = name === 'spawn_worker'
      ? { taskId: 'TASK-1', title: '测试', prompt: '检查不支持的服务档位', serviceTier: 'slow' }
      : { defaultProfile: { ...profile, serviceTier: 'slow' } };
    const result = await rpc('tools/call', { name, arguments: args }, name, undefined, true);
    assert.ok(result.isError);
    assert.match(result.content[0].text, /serviceTier/);
  }
  for (const name of ['send_worker_message', 'app_send_worker_message']) {
    const args = { workerId: 'wrk_test', message: '继续', serviceTier: 'slow' };
    const result = await rpc('tools/call', { name, arguments: args }, name, undefined, true);
    assert.ok(result.isError);
    assert.match(result.content[0].text, /serviceTier/);
  }
  await save('droid');
  assert.doesNotMatch(fs.readFileSync(store.profilesPath, 'utf8'), /serviceTier/);
  const pi = { ...profile, provider: 'pi' } as const;
  store.updateProfiles({ defaultProfile: pi, roleOverrides: { research: pi } });
  assert.doesNotMatch(fs.readFileSync(store.profilesPath, 'utf8'), /serviceTier/);
});

it('派工可覆盖角色档位，修改偏好后恢复仍使用原记录', async t => {
  const { store } = project(t);
  const taskId = store.createTask({ title: '测试' }).id;
  const runner = new WorkerRunner(store);
  const tiers: WorkerStartParams['serviceTier'][] = [];
  const fake = (params: WorkerStartParams) => {
    tiers.push(params.serviceTier);
    return { command: process.execPath, args: ['-e', 'console.log(JSON.stringify({thread_id:"session"}))'], cwd: params.worktreePath };
  };
  t.mock.method(codex, 'detect', () => ({ provider: 'codex', available: true }));
  t.mock.method(codex, 'buildStartCommand', fake);
  const resume = t.mock.method(codex, 'buildResumeCommand', fake);
  invalidateCliCache();
  t.after(invalidateCliCache);
  store.updateProfiles({ defaultProfile: profile, roleOverrides: { research: { ...profile, serviceTier: 'flex' } } });
  const turn = (run: (done: (meta: WorkerRunMeta) => void) => Promise<WorkerRunMeta>) =>
    new Promise<WorkerRunMeta>((resolve, reject) => {
      run(meta => { if (meta.status === 'failed') resolve(meta); }).catch(reject);
    });
  const opts = { taskId, title: '测试', prompt: '测试', role: 'research', provider: 'codex' } as const;
  await turn(onStatusChange => runner.spawnWorker({ ...opts, onStatusChange }));
  const worker = await turn(onStatusChange => runner.spawnWorker({ ...opts, serviceTier: 'ultrafast', onStatusChange }));
  assert.equal(worker.sessionId, 'session');
  assert.equal(store.requireActiveWorker(worker.workerId).serviceTier, 'ultrafast');
  store.updateProfiles({ roleOverrides: { research: null } });
  assert.equal(store.resolveProfileForRole('research').serviceTier, 'fast');
  await turn(done => runner.resumeWorker(worker.workerId, '继续', done));
  assert.equal(resume.mock.callCount(), 1);
  assert.deepEqual(tiers, ['flex', 'ultrafast', 'ultrafast']);

  // 旧记录即使带有残留档位，其他提供方恢复时也不应保留或传给 CLI。
  store.saveWorkerMeta({ ...worker, provider: 'droid' });
  t.mock.method(CLI_ADAPTERS.droid, 'detect', () => ({ provider: 'droid', available: true }));
  t.mock.method(CLI_ADAPTERS.droid, 'buildResumeCommand', fake);
  await turn(onStatusChange => runner.resumeWorker(worker.workerId, '继续', { serviceTier: 'fast', onStatusChange }));
  assert.equal(tiers.length, 4);
  assert.equal(tiers.at(-1), undefined);
  assert.ok(!('serviceTier' in store.requireActiveWorker(worker.workerId)));
});

it('网页与原生侧栏只为 Codex 显示档位，角色可单独切回默认', async t => {
  const hooks = registerHooks({
    load: (url, ctx, next) => url.endsWith('.svg')
      ? { format: 'module', source: 'export default ""', shortCircuit: true } : next(url, ctx),
  });
  t.after(() => hooks.deregister());
  const { SettingsTab } = await import('../../ui/components/SettingsTab.js');
  const sb = new Sidebar();
  sb.host = { redraw() {} } as Sidebar['host'];
  sb.snapshot.state = { ...sb.snapshot.state, workspaceRoot: '/repo', initialized: true };
  sb.settings.rolesOpen = true;
  const renderWeb = () => renderToStaticMarkup(createElement(SettingsTab, {
    snapshot: sb.snapshot, hostLocale: 'en', uiLanguage: 'en', delegationMode: 'default',
  } as React.ComponentProps<typeof SettingsTab>));
  const controls = new Map<string, Record<string, unknown>>();
  const el = new Proxy({} as Elements, { get: () => (props: Record<string, unknown>) => {
    if (typeof props.key === 'string') controls.set(props.key, props);
    return props;
  } });
  const renderNative = () => {
    controls.clear();
    drawSettings({ sb, el, surface: 'terminal' });
  };
  sb.snapshot.profiles.defaultProfile = profile;
  sb.snapshot.profiles.roleOverrides = { review: { ...profile, serviceTier: 'flex' } };
  assert.match(renderWeb(), /Speed.*Fast/s);
  renderNative();
  assert.equal(controls.get('default-tier')?.value, 'fast');
  assert.equal(controls.get('role-tier:review')?.value, 'flex');
  const pick = (key: string, value: string) => {
    const onSelect = controls.get(key)?.onSelect;
    assert.ok(typeof onSelect === 'function');
    onSelect(value);
    renderNative();
  };
  pick('default-tier', 'ultrafast');
  pick('role-tier:review', 'inherit');
  assert.equal(sb.settings.profile?.serviceTier, 'ultrafast');
  assert.equal(sb.settings.roles?.review?.serviceTier, undefined);
  pick('default-cli', 'droid');
  assert.ok(!controls.has('default-tier'));
  assert.ok(!('serviceTier' in sb.settings.profile!));
  const droid = { ...profile, provider: 'droid' } as const;
  sb.snapshot.profiles.defaultProfile = droid;

  assert.doesNotMatch(renderWeb(), /Speed/);
  renderNative();
  assert.ok(!controls.has('default-tier'));
  assert.equal(controls.get('role-tier:review')?.value, 'inherit');
  const patch = workerProfilePatch(droid, { review: droid, research: profile });
  assert.ok(!('serviceTier' in patch.defaultProfile));
  assert.ok(!('serviceTier' in patch.roleOverrides.review!));
  assert.equal(patch.roleOverrides.research?.serviceTier, 'fast');
});

it('十份字典均提供速度档位标签与全部选项', () => {
  assert.equal(Object.keys(DICTIONARIES).length, 10);
  const labels = {
    en: 'Default', 'zh-CN': '默认', 'zh-TW': '預設', ja: 'デフォルト', ko: '기본값',
    de: 'Standard', fr: 'Par défaut', es: 'Predeterminado', 'pt-BR': 'Padrão', ru: 'По умолчанию',
  };
  for (const [locale, messages] of Object.entries(DICTIONARIES)) {
    assert.equal(messages['settings.serviceTier.inherit'], labels[locale as keyof typeof labels]);
    assert.ok(messages['settings.serviceTier'].trim());
    const options = serviceTierOptions(key => messages[key]);
    assert.deepEqual(options.map(o => o.value), ['inherit', 'fast', 'ultrafast', 'flex']);
    assert.ok(options.every(o => o.label.trim()));
  }
});
