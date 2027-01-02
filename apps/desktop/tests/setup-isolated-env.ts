import '@rail/core/data-dir';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Each test worker gets a throwaway HOME, data directories and PATH without any host gh binary.
const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-desktop-test-'));
const isolatedHome = path.join(isolatedRoot, 'home');
const isolatedData = path.join(isolatedRoot, 'plugin-data');
const isolatedClaudeData = path.join(isolatedRoot, 'claude-plugin-data');
const isolatedTmp = path.join(isolatedRoot, 'tmp');
const isolatedBin = path.join(isolatedRoot, 'bin');
for (const dir of [isolatedHome, isolatedData, isolatedClaudeData, isolatedTmp, isolatedBin]) {
  fs.mkdirSync(dir, { recursive: true });
}

function hasGh(entry: string): boolean {
  try {
    fs.accessSync(path.join(entry, 'gh'), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function mirrorWithoutGh(source: string, destination: string): void {
  fs.mkdirSync(destination, { recursive: true });
  let names: string[];
  try {
    names = fs.readdirSync(source);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'gh') continue;
    try {
      fs.symlinkSync(path.join(source, name), path.join(destination, name));
    } catch {
      // Skip entries that cannot be linked.
    }
  }
}

function sanitizePath(pathValue: string): string {
  const kept: string[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const entry of pathValue.split(path.delimiter)) {
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    if (!hasGh(entry)) {
      kept.push(entry);
      continue;
    }
    const shim = path.join(isolatedBin, String(index++));
    mirrorWithoutGh(entry, shim);
    kept.push(shim);
  }
  return kept.join(path.delimiter);
}

process.env.HOME = isolatedHome;
process.env.COREPACK_HOME = path.join(isolatedHome, '.cache', 'node', 'corepack');
process.env.WORKSTREAM_DATA_DIR = isolatedData;
process.env.PLUGIN_DATA = isolatedData;
process.env.CLAUDE_PLUGIN_DATA = isolatedClaudeData;
// Keep test-created workspace fixtures outside temporary-path filtering while
// they still live in this throwaway root and are removed on exit.
process.env.TMPDIR = isolatedTmp;
process.env.WORKSTREAM_TEST_ALLOW_TEMPORARY_PROJECTS = '1';
process.env.PATH = sanitizePath(process.env.PATH ?? '/usr/bin:/bin');

process.once('exit', () => {
  try {
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of the temporary test root.
  }
});

export {};
