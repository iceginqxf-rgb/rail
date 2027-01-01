import type { HostBrand, OrchestratorHost } from '@rail/core/host-types'

export const SUPPORTED_HOST_IDS: OrchestratorHost[] = [
  'antigravity', 'claude-code', 'codex', 'grok-bot'
]

export interface HostSetup {
  connectorJson?: string
  skillPath?: string
  setupPrompt: string
}

export type GrokBotSetup = HostSetup & { connectorJson: string; skillPath: string }

export type HostPluginState = 'installable' | 'updatable' | 'latest' | 'repair'

export interface HostPluginStatus {
  id: OrchestratorHost
  displayName: string
  brand: HostBrand
  /** True when the corresponding host app or local configuration exists on this machine. */
  installed: boolean
  installState: 'synced' | 'outdated' | 'not_installed' | 'broken'
  /** Unified four-state label shared with Worker CLI settings. */
  state: HostPluginState
  sourceVersion: string | null
  installedVersion: string | null
  targetPath: string
  symlinkCount: number
  /** Stable reason for localization. Never forward file contents or command errors. */
  detail: 'ready' | 'missing' | 'version_mismatch' | 'wrong_target' | 'unsafe_link'
    | 'invalid_manifest' | 'invalid_installation' | 'missing_files' | 'node_unavailable' | 'io_error'
    | 'claude_unavailable' | 'marketplace_conflict' | 'install_failed'
  /** First missing artifact relative to the installation root, when known. */
  missingFile?: string
  setup?: HostSetup
}

export const HOST_PLUGIN_STATE_KEYS = {
  installable: 'settings.state.installable',
  updatable: 'settings.state.updatable',
  latest: 'settings.state.latest',
  repair: 'settings.state.repair'
} as const satisfies Record<HostPluginState, string>

export function hostPluginState(
  status: Pick<HostPluginStatus, 'installState'> | HostPluginStatus['installState']
): HostPluginState {
  const installState = typeof status === 'string' ? status : status.installState
  switch (installState) {
    case 'synced': return 'latest'
    case 'outdated': return 'updatable'
    case 'not_installed': return 'installable'
    default: return 'repair'
  }
}

export function filterInstalledHosts(statuses: HostPluginStatus[]): HostPluginStatus[] {
  return statuses.filter(status => status.installed === true)
}

// Grok Bot requires manual connector setup.
export function canSyncHostPlugin(id: OrchestratorHost): boolean {
  return id === 'antigravity' || id === 'claude-code' || id === 'codex'
}

// This module also runs in the renderer. Accept literal absolute paths only.
function absoluteFile(path: string): string {
  if (typeof path !== 'string' || !/^(?:\/|[a-z]:[\\/]).+/i.test(path)
    || /[\0\r\n]|\$[\w{(]|%\w+%|[\\/]$/.test(path)) {
    throw new Error('Expected an absolute file path')
  }
  return path
}

export function buildGrokBotConnectorConfig(paths: {
  nodeBinaryPath: string
  serverEntryPath: string
}): string {
  return JSON.stringify({
    mcpServers: {
      workstream: {
        type: 'stdio',
        executionTarget: 'desktop',
        command: absoluteFile(paths.nodeBinaryPath),
        args: [absoluteFile(paths.serverEntryPath)],
        startupTimeoutSec: 20
      }
    }
  }, null, 2)
}

export function buildGrokBotSetupPrompt({
  connectorJson, skillPath
}: { connectorJson: string; skillPath: string }): string {
  // Rebuild from the two allowed paths so a pasted config cannot leak extra fields.
  const server = JSON.parse(connectorJson)?.mcpServers?.workstream
  const config = buildGrokBotConnectorConfig({
    nodeBinaryPath: server?.command,
    serverEntryPath: server?.args?.[0]
  })
  return [
    '请在 Grok Bot 桌面版的 Connect apps → Add custom connector 中选择 JSON，粘贴以下配置：',
    config,
    `在目标 Bot 中添加 workstream 技能，使用 ${absoluteFile(skillPath)} 的完整内容。`,
    '请使用 Workstream，先向我确认 Git 仓库的绝对路径，再选择项目并查看进度。'
  ].join('\n\n')
}

const HOST_SETUP_GUIDANCE: Record<OrchestratorHost, string[]> = {
  antigravity: [
    '请在 Antigravity 中打开 Settings → Plugins，确认 Workstream 插件已启用。',
    '新建会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  'claude-code': [
    '请在 Claude Code 中打开插件面板（/plugin），确认 Workstream 插件已启用。',
    '重新打开会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  codex: [
    '请在 Codex Desktop 中打开 Plugins 面板，确认 Workstream 插件已启用。',
    '新建会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  'grok-bot': [
    '请在 Grok Bot 桌面版的 Connect apps → Add custom connector 中选择 JSON，并接入本机 Workstream MCP 连接器。',
    '在目标 Bot 中添加 workstream 技能后，使用 Workstream 选择要处理的 Git 仓库与项目。'
  ]
}

/** Copyable setup guidance for all four hosts. Never includes tokens or environment secrets. */
export function buildHostSetupPrompt(id: OrchestratorHost, setup?: HostSetup): string {
  if (id === 'grok-bot' && setup?.connectorJson && setup.skillPath) {
    return buildGrokBotSetupPrompt({ connectorJson: setup.connectorJson, skillPath: setup.skillPath })
  }
  const guidance = HOST_SETUP_GUIDANCE[id] ?? HOST_SETUP_GUIDANCE.antigravity
  return guidance.join('\n\n')
}
