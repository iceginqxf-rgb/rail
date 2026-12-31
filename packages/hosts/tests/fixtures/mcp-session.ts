import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import type { WorkstreamStore } from '../../../core/server/storage.js';

const root = path.resolve(import.meta.dirname, '../..');
export const html = path.join(root, '../ui/dist/index.html');

export async function session(t: TestContext, home: string, store: WorkstreamStore, env: NodeJS.ProcessEnv = {}) {
  const { workspaceRoot, pluginDataDir } = store;
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), path.join(root, '../core/server/index.ts')], {
    cwd: workspaceRoot, stdio: ['pipe', 'pipe', 'inherit'],
    env: { HOME: home, PATH: process.env.PATH, WORKSTREAM_DATA_DIR: pluginDataDir, WORKSTREAM_UI_HTML: html, ...env },
  });
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const frameBytes = new Map<string, number>();
  let nextId = 0;
  async function rpc(method: string, params: object, label = method, id: number | string = ++nextId, expectError = false) {
    if (typeof id === 'number') nextId = Math.max(nextId, id);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const { value } = await replies.next();
    assert.ok(value);
    const bytes = Buffer.byteLength(value) + 1;
    frameBytes.set(label, bytes);
    t.diagnostic(label + ' ' + bytes + ' B');
    assert.ok(bytes < (method === 'resources/read' ? 1024 : 512) * 1024);
    if (method === 'tools/call') assert.doesNotMatch(value, /\ufffd|\\ud[89ab][0-9a-f]{2}|\\ud[cdef][0-9a-f]{2}/i);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    assert.ok(response.result, value.slice(0, 500));
    if (!expectError) assert.ok(!response.result.isError, value.slice(0, 500));
    return response.result;
  }
  const call = (name: string, args = {}) => rpc('tools/call', { name, arguments: { workspaceRoot, ...args } }, name);
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'probe', version: '1' } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return { rpc, call, frameBytes };
}
