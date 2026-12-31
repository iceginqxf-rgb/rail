import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { isDisallowedWorkspaceRoot, isPluginCacheDir } from '../../core/server/workspace-guard.js';
import type { WorkerRunMeta } from '../../core/server/types.js';

process.env.WORKSTREAM_HOST = 'codex';
const { CLI_ADAPTERS, WORKER_ADAPTERS, invalidateCliCache } = await import('../../core/server/workers/adapters.js');
const { defaultWorkerProfiles } = await import('../../core/server/storage.js');
const { nativeDispatchResult } = await import('../../core/server/mcp-result.js');

it('Codex Desktop 仅使用外部 CLI，默认配置按可用性和优先级选择', t => {
  assert.deepEqual(WORKER_ADAPTERS, CLI_ADAPTERS);
  const available = new Set(['codex', 'pi']);
  for (const adapter of Object.values(WORKER_ADAPTERS)) {
    const { provider, label, binary } = adapter;
    assert.ok(binary);
    t.mock.method(adapter, 'detect', () => ({
      provider, label, binary, available: available.has(provider), suggestedModels: [provider + '-model'],
    }));
  }
  t.after(invalidateCliCache);
  assert.deepEqual(defaultWorkerProfiles().defaultProfile, {
    provider: 'codex', model: 'codex-model', reasoningEffort: 'high',
  });
  available.delete('codex');
  invalidateCliCache();
  assert.equal(defaultWorkerProfiles().defaultProfile.provider, 'pi');
  available.clear();
  invalidateCliCache();
  assert.equal(defaultWorkerProfiles().defaultProfile.provider, 'droid');
});

it('无原生提供方时不提示调用原生子代理工具', () => {
  const result = nativeDispatchResult({ workerId: 'wrk_test' } as WorkerRunMeta,
    { label: '任务', validator: false, requestIdBytes: 1 });
  assert.match(result.content[0].text, /外部 CLI/);
  assert.doesNotMatch(result.content[0].text, /invoke_subagent|Agent|nativeSubagentBrief/);
});

it('允许普通同名项目，仅拒绝宿主插件缓存及其符号链接', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-cache-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cache = path.join(home, '.codex/plugins/cache/market/plugin/1');
  const project = path.join(home, 'shop/plugins/cache/redis');
  const alias = path.join(home, 'cache-link');
  const projectAlias = path.join(home, 'plugin-cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.symlinkSync(cache, alias, 'dir');
  fs.symlinkSync(project, projectAlias, 'dir');

  for (const dir of [
    '/Users/dev/src/plugin-cache', '/Users/dev/shop/plugins/cache/redis',
    '/Users/dev/.codex/plugins/cache-tools', '/Users/dev/.claude/plugin-cache-old',
    project, projectAlias,
  ]) {
    assert.equal(isPluginCacheDir(dir), false, dir);
    assert.equal(isDisallowedWorkspaceRoot(dir), false, dir);
  }
  for (const dir of [
    cache, alias, path.join(alias, 'new'), path.join(home, '.codex/plugins/cache'),
    path.join(home, '.claude/plugins/cache/market'), path.join(home, '.claude/plugin-cache'),
    path.join(home, '.gemini/config/plugins/market'), path.join(home, '.gemini/antigravity/builtin/plugins'),
  ]) {
    assert.equal(isPluginCacheDir(dir), true, dir);
    assert.equal(isDisallowedWorkspaceRoot(dir), true, dir);
  }
});
