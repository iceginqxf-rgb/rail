import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type SshHostResolver = (host: string) => string | null;

function isGitHubHost(host: string): boolean {
  return host === 'github.com' || host === 'ssh.github.com';
}

// Only literal, single-host blocks can establish an alias. Never evaluate Match
// commands, expand Includes, or guess how a pattern affects a HostName.
function parseSshAliases(config: string): Map<string, string | null> {
  const aliases = new Map<string, string | null>();
  let host: string | undefined;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim().toLowerCase();
    if (!line || line.startsWith('#')) continue;
    const [, key, value] = /^([^\s=]+)(?:\s*=\s*|\s+)(.*)$/.exec(line) ?? [];
    if (!key || key === 'include' || key === 'match') return new Map();
    if (key === 'host') {
      host = /^[a-z0-9._-]+$/.test(value) ? value : undefined;
    } else if (key === 'hostname') {
      if (!host) return new Map();
      const previous = aliases.get(host);
      aliases.set(host, previous === undefined || previous === value ? value : null);
    }
  }
  return aliases;
}

// Scope the lazy read to one remote scan so edits are visible on the next snapshot.
export function createSshHostResolver(
  readConfig = () => readFileSync(join(homedir(), '.ssh', 'config'), 'utf8')
): SshHostResolver {
  let aliases: Map<string, string | null> | undefined;
  return (host) => {
    if (!aliases) {
      try {
        aliases = parseSshAliases(readConfig());
      } catch {
        aliases = new Map();
      }
    }
    return aliases.get(host.toLowerCase()) ?? null;
  };
}

export function parseGitHubRemote(
  remoteUrl: string,
  resolveSshHost: SshHostResolver = createSshHostResolver()
): { owner: string; repo: string } | null {
  const remote = remoteUrl.trim();
  // Match the authority and raw path separately. URL normalization could hide
  // extra path segments such as "other/../owner/repo".
  const url = /^(?<protocol>https|ssh):\/\/(?:[^@/\\?#\s]+@)?(?<host>[\w.-]+)(?::(?<port>\d+))?\/(?<path>.+)$/i;
  const scp = /^(?:[\w.-]+@)?(?<host>[\w.-]+):\/?(?<path>.+)$/;
  const parts = (url.exec(remote) ?? scp.exec(remote))?.groups;
  if (!parts) return null;
  if (parts.port && (Number(parts.port) < 1 || Number(parts.port) > 65535)) return null;

  const host = parts.host.toLowerCase();
  const match = /^([\w-]+)\/([\w.-]+)\/?$/.exec(parts.path);
  if (!match) return null;
  const repo = match[2].replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..') return null;

  if (!isGitHubHost(host)) {
    if (parts.protocol?.toLowerCase() === 'https') return null;
    const target = resolveSshHost(host);
    if (!target || !isGitHubHost(target.toLowerCase())) return null;
  }
  return { owner: match[1], repo };
}
