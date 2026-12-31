import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { root, stageRuntime } from './lib/stage-runtime.mjs';

const plugin = path.join(root, 'codex/harness-workstream');
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const logo = 'assets/logo.svg';

if (!fs.readFileSync(path.join(root, logo)).equals(fs.readFileSync(path.join(plugin, logo)))) {
  throw new Error('请先同步 assets/logo.svg 到 codex/harness-workstream/assets/logo.svg');
}
stageRuntime(plugin, values.out, 'Codex', ['hooks']);
