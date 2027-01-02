import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-dir.js';

// Loaded by claude-code/hook.mjs on every prompt, so import nothing heavier.

interface GitCheckout {
  /** The folder that holds `.git`. */
  top: string;
  /** The main checkout of the repository, the same as `top` outside a linked worktree. */
  main: string;
}

export function gitCheckout(dir: string): GitCheckout | null {
  try {
    let top = path.resolve(dir);
    while (!fs.existsSync(path.join(top, '.git'))) {
      if (path.dirname(top) === top) return null;
      top = path.dirname(top);
    }
    const dotGit = path.join(top, '.git');
    if (fs.statSync(dotGit).isDirectory()) return { top, main: top };
    const gitDir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1].trim();
    // Only a linked worktree has a commondir file. A submodule is a checkout of its own.
    const commonFile = gitDir && path.resolve(top, gitDir, 'commondir');
    if (!commonFile || !fs.existsSync(commonFile)) return { top, main: top };
    const common = path.resolve(path.dirname(commonFile), fs.readFileSync(commonFile, 'utf8').trim());
    // A bare repository has no main checkout.
    return { top, main: path.basename(common) === '.git' ? path.dirname(common) : top };
  } catch {
    return null;
  }
}

/** A copied `.workstream/` still names the project it came from. */
function ownsWorkstream(dir: string): boolean {
  const dataDir = path.join(dir, DATA_DIR);
  try {
    let stateFile = path.join(dataDir, 'state.json');
    const manifestFile = path.join(dataDir, 'workstreams.json');
    if (fs.existsSync(manifestFile)) {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as {
        activeWorkstreamId?: unknown; streams?: Array<{ id?: unknown }>;
      };
      const streamId = typeof manifest.activeWorkstreamId === 'string' && manifest.activeWorkstreamId
        ? manifest.activeWorkstreamId
        : (manifest.streams ?? []).find((stream) => typeof stream?.id === 'string')?.id;
      if (typeof streamId !== 'string') return false;
      stateFile = path.join(dataDir, 'streams', streamId, 'state.json');
    }
    const { workspaceRoot } = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return fs.realpathSync(workspaceRoot) === fs.realpathSync(dir);
  } catch {
    return false;
  }
}

/**
 * The project of a directory in which Claude Code runs. A session worktree belongs to the project
 * of its main checkout, unless a workstream was already set up in the worktree itself.
 */
export function projectRoot(dir: string): string {
  const root = path.resolve(dir);
  const checkout = gitCheckout(root);
  if (!checkout || checkout.top === checkout.main || ownsWorkstream(root)) return root;
  const same = path.join(checkout.main, path.relative(checkout.top, root));
  return fs.existsSync(same) ? same : checkout.main;
}
