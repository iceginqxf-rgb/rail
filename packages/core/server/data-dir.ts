import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getHostDescriptor } from './host-types.js';
export { isDisallowedWorkspaceRoot, isPluginCacheDir } from './workspace-guard.js';
export type { OrchestratorHost } from './host-types.js';

/** The folder in a project that holds its workstream. Every host works on the same one. */
export const DATA_DIR = '.workstream';

/** The entry point sets WORKSTREAM_HOST before loading the server or hooks. */
export const HOST_DESCRIPTOR = getHostDescriptor(process.env.WORKSTREAM_HOST);
export const { id: HOST, nativeProvider: NATIVE_PROVIDER, profilesFile: PROFILES_FILE } = HOST_DESCRIPTOR;

/** 显式数据目录由入口传入。直接运行时，选仓宿主也有自己的绑定空间。 */
export function pluginDataDir(): string {
  const configured = process.env.WORKSTREAM_DATA_DIR || process.env.PLUGIN_DATA;
  if (configured) return configured;
  const home = process.env.HOME || '/tmp';
  return HOST_DESCRIPTOR.workspaceMode === 'picker'
    ? path.join(home, '.config', 'harness-workstream', HOST)
    : path.join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream');
}

function canonicalPath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    const parent = path.dirname(dir);
    return parent === dir ? dir : path.join(canonicalPath(parent), path.basename(dir));
  }
}

function pathWithin(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

const SYSTEM_TEMP_ROOTS = [
  '/tmp',
  '/private/tmp',
  '/var/folders',
  '/private/var/folders',
  '/var/tmp',
  '/private/var/tmp',
  os.tmpdir(),
].filter(Boolean);

/**
 * True for throwaway directories under /tmp, /var/folders or the OS temp root.
 * Such checkouts are test fixtures, never projects worth remembering in a host registry.
 */
export function isTemporaryWorkspacePath(workspaceRoot: string): boolean {
  if (!workspaceRoot) return false;
  const resolved = path.resolve(workspaceRoot);
  const real = canonicalPath(resolved);
  for (const root of new Set(SYSTEM_TEMP_ROOTS)) {
    const absolute = path.resolve(root);
    const realRoot = canonicalPath(absolute);
    if (pathWithin(resolved, absolute) || pathWithin(resolved, realRoot) ||
        pathWithin(real, absolute) || pathWithin(real, realRoot)) return true;
  }
  return false;
}

function existingRegistry(file: string): string | null {
  try {
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function listSubdirectoryRegistries(parent: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(parent, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const file = path.join(parent, entry.name, 'projects.json');
    if (existingRegistry(file)) out.push(file);
  }
  return out.sort();
}

/**
 * Existing projects.json registries of the four host apps on this machine.
 * Only files that are actually present are returned.
 */
export function discoverHostProjectRegistries(homeDir: string = os.homedir()): string[] {
  const home = path.resolve(homeDir);
  const candidates: string[] = [];
  for (const directory of [
    path.join(home, '.gemini', 'antigravity', 'plugin_data', 'harness-workstream'),
    path.join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream'),
    path.join(home, '.config', 'harness-workstream', 'grok-bot'),
  ]) {
    const file = existingRegistry(path.join(directory, 'projects.json'));
    if (file) candidates.push(file);
  }
  candidates.push(
    ...listSubdirectoryRegistries(path.join(home, '.claude', 'plugins', 'data')),
    ...listSubdirectoryRegistries(path.join(home, '.codex', 'plugins', 'data', 'agent-plugins')),
  );
  return [...new Set(candidates)].sort();
}
