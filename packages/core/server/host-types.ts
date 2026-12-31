/** Shared by the server, web UI and native sidebars. Keep this module dependency-free. */
export interface HostCapabilityDescriptor {
  readonly id: string;
  readonly displayName: string;
  /** Icon key, independent of whether the host can run native workers. */
  readonly brand: string;
  readonly profilesFile: string;
  readonly nativeProvider: string | null;
  readonly workspaceMode: 'host-bound' | 'picker';
  readonly uiTier: 'shared-web' | 'native-shell';
  readonly wakeupMode: 'run_command' | 'bash' | 'wait' | 'page';
  readonly installEntry: string;
}

export const HOST_REGISTRY = {
  antigravity: {
    id: 'antigravity',
    displayName: 'Antigravity',
    brand: 'antigravity',
    profilesFile: 'profiles.json',
    nativeProvider: 'antigravity',
    workspaceMode: 'host-bound',
    uiTier: 'shared-web',
    wakeupMode: 'run_command',
    installEntry: 'plugin.json',
  },
  'claude-code': {
    id: 'claude-code',
    displayName: 'Claude Code',
    brand: 'claude',
    profilesFile: 'profiles.claude-code.json',
    nativeProvider: 'claude',
    workspaceMode: 'host-bound',
    uiTier: 'native-shell',
    wakeupMode: 'bash',
    installEntry: '.claude-plugin/plugin.json',
  },
  codex: {
    id: 'codex',
    displayName: 'Codex Desktop',
    brand: 'codex',
    profilesFile: 'profiles.codex.json',
    nativeProvider: null,
    workspaceMode: 'host-bound',
    uiTier: 'shared-web',
    wakeupMode: 'wait',
    installEntry: 'codex/harness-workstream/plugin.json',
  },
  'grok-bot': {
    id: 'grok-bot',
    displayName: 'Grok Bot',
    brand: 'grok',
    profilesFile: 'profiles.grok-bot.json',
    nativeProvider: null,
    workspaceMode: 'picker',
    uiTier: 'shared-web',
    wakeupMode: 'wait',
    installEntry: 'grok-bot/plugin.json',
  },
} as const satisfies Record<string, HostCapabilityDescriptor>;

export type OrchestratorHost = keyof typeof HOST_REGISTRY;

export type HostBrand = (typeof HOST_REGISTRY)[OrchestratorHost]['brand'];

export function isRegisteredHost(id: unknown): id is OrchestratorHost {
  return typeof id === 'string' && Object.hasOwn(HOST_REGISTRY, id);
}

/** Unmarked processes and legacy orchestrator prompts predate multi-host support. */
export function getHostDescriptor(id?: string | null) {
  return isRegisteredHost(id) ? HOST_REGISTRY[id] : HOST_REGISTRY.antigravity;
}

export function listRegisteredHosts() {
  return Object.values(HOST_REGISTRY);
}
