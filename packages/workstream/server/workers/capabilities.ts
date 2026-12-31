import { execFileSync } from 'node:child_process';
import { createSshHostResolver, parseGitHubRemote } from '../github/remote-url.js';
import type { WorkspaceCapabilities } from '../types.js';

const NO_GIT: WorkspaceCapabilities = {
  hasGitRepo: false,
  hasGitWorktree: false,
  defaultBranch: null,
  hasGitHubRemote: false,
};

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return null;
  }
}

function hasRef(root: string, ref: string): boolean {
  return git(root, ['rev-parse', '--verify', '--quiet', ref]) !== null;
}

function detectDefaultBranch(root: string): string | null {
  const originHead = git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const remoteDefault = originHead?.replace(/^refs\/remotes\/origin\//, '');
  // A stale origin/HEAD can name a branch that was renamed or pruned since the clone.
  if (
    remoteDefault &&
    (hasRef(root, `refs/heads/${remoteDefault}`) || hasRef(root, `refs/remotes/origin/${remoteDefault}`))
  ) {
    return remoteDefault;
  }
  for (const branch of ['main', 'master']) {
    if (hasRef(root, `refs/heads/${branch}`)) return branch;
  }
  // Also names the unborn branch of an empty repository; null when HEAD is detached.
  return git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || null;
}

/** Ref usable in `git diff` when the default branch only exists on origin. */
export function resolveBaseRef(root: string, defaultBranch: string): string {
  return hasRef(root, `refs/heads/${defaultBranch}`) ? defaultBranch : `origin/${defaultBranch}`;
}

/** Probed on every call: the user can `git init`, commit or add a remote at any time. */
export function detectWorkspaceCapabilities(
  root: string,
  resolveSshHost = createSshHostResolver()
): WorkspaceCapabilities {
  if (!root || git(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { ...NO_GIT };
  const remotes = git(root, ['remote', '-v']) ?? '';
  let githubOrigin: string | undefined;
  let hasGitHubRemote = false;
  for (const line of remotes.split(/\r?\n/)) {
    // Keep spaces and parentheses in the URL. Git may append a partial clone filter after (fetch).
    const match = /^(\S+)\s+(.+) \((fetch|push)\)(?:\s+\[[^\]]+\])?$/.exec(line);
    if (!match) continue;
    const parsed = parseGitHubRemote(match[2], resolveSshHost);
    if (!parsed) continue;
    hasGitHubRemote = true;
    if (match[1] === 'origin' && match[3] === 'fetch') githubOrigin = `${parsed.owner}/${parsed.repo}`;
  }
  return {
    hasGitRepo: true,
    hasGitWorktree: hasRef(root, 'HEAD'),
    defaultBranch: detectDefaultBranch(root),
    hasGitHubRemote,
    ...(githubOrigin && { githubOrigin }),
  };
}
