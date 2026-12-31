import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SYSTEM_DIRS = [
  '/tmp',
  '/private',
  '/private/tmp',
  '/var',
  '/var/tmp',
  '/private/var',
  '/private/var/tmp',
  '/etc',
  '/private/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/opt',
  '/dev',
  '/home',
  '/Users',
  '/Volumes',
  '/System',
  '/Library',
  '/Applications',
];

function canonicalPath(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    // 打开项目时末级目录可能还不存在，仍须检查上级符号链接。
    const parent = path.dirname(dir);
    return parent === dir ? dir : path.join(canonicalPath(parent), path.basename(dir));
  }
}

function isHostPluginPath(dir: string): boolean {
  const normalized = dir.split(path.sep).join('/');
  return /(?:^|\/)\.(?:codex|claude|gemini|antigravity)\/(?:plugins\/cache|plugin-cache)(?:\/|$)/i.test(normalized)
    || /(?:^|\/)\.gemini\/(?:config|antigravity(?:-acp|-cli)?\/builtin)\/plugins(?:\/|$)/i.test(normalized);
}

export function isPluginCacheDir(dir: string): boolean {
  const resolved = path.resolve(dir);
  return isHostPluginPath(resolved) || isHostPluginPath(canonicalPath(resolved));
}

export function isDisallowedWorkspaceRoot(dir: string): boolean {
  const resolved = path.resolve(dir);
  const real = canonicalPath(resolved);
  if (isHostPluginPath(resolved) || isHostPluginPath(real) || real === path.parse(real).root) return true;
  return [os.homedir(), os.tmpdir(), ...SYSTEM_DIRS].some((blocked) => {
    const candidate = path.resolve(blocked);
    return resolved === candidate || real === canonicalPath(candidate);
  });
}
