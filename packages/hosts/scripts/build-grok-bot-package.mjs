import path from 'node:path';
import { parseArgs } from 'node:util';
import { root, stageRuntime } from './lib/stage-runtime.mjs';

const plugin = path.join(root, 'grok-bot');
const { values } = parseArgs({
  options: { out: { type: 'string' }, 'print-connector-json': { type: 'boolean' } },
});

if (values['print-connector-json']) {
  const workstream = {
    type: 'stdio',
    executionTarget: 'desktop',
    command: process.execPath,
    args: [path.join(plugin, 'mcp/server.mjs')],
    startupTimeoutSec: 20,
  };
  console.log(JSON.stringify({ mcpServers: { workstream } }, null, 2));
} else {
  stageRuntime(plugin, values.out, 'Grok Bot');
}
