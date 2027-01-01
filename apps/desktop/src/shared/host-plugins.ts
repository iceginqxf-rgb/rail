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

export type HostUpdateMode = 'managed' | 'manual'

export interface HostPluginStatus {
  id: OrchestratorHost
  displayName: string
  brand: HostBrand
  /** True when the corresponding host app or local configuration exists on this machine. */
  installed: boolean
  installState: 'synced' | 'outdated' | 'not_installed' | 'broken'
  /** Unified four-state label shared with Worker CLI settings. */
  state: HostPluginState
  /** Whether Rail can safely rewrite the installation, or only report manual guidance. */
  updateMode?: HostUpdateMode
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

export function canRunHostSync(status: HostPluginStatus): boolean {
  const state = status.state ?? hostPluginState(status)
  if (!canSyncHostPlugin(status.id) || status.updateMode === 'manual' || state === 'latest') {
    return false
  }
  if (state !== 'repair') return true
  // Claude Code only installs a missing plugin or updates a verified version.
  // Other repair states are terminal in checkClaude and must not offer a no-op action.
  if (status.id === 'claude-code') return false
  if (status.detail === 'unsafe_link' || status.detail === 'io_error' ||
    status.detail === 'invalid_installation' || status.detail === 'marketplace_conflict' ||
    status.detail === 'install_failed' || status.detail === 'claude_unavailable' ||
    status.detail === 'node_unavailable' || status.detail === 'missing_files') {
    return status.id === 'codex' && status.detail === 'missing_files'
  }
  if (status.id === 'antigravity' && status.detail === 'wrong_target') {
    return status.symlinkCount > 0
  }
  if (status.id === 'antigravity' && status.detail === 'invalid_manifest') {
    return status.sourceVersion !== null
  }
  return false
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
    '请按以下步骤在 Grok Bot 桌面版接入本机 Workstream MCP 连接器：',
    '1. 安装并登录 Grok Bot 桌面版（如未安装，从 https://grok.com 下载安装）。\n' +
      '2. 打开 Grok Bot 桌面版的 Connect apps → Add custom connector，选择 JSON 并粘贴以下配置：',
    config,
    `3. 在目标 Bot 中添加 workstream 技能，使用 ${absoluteFile(skillPath)} 的完整内容。`,
    '4. 保存连接器后确认 workstream MCP 连接器显示已连接，然后在 Bot 中输入 Workstream，' +
      '先确认 Git 仓库的绝对路径，再选择项目并查看进度。'
  ].join('\n\n')
}

const HOST_SETUP_GUIDANCE: Record<OrchestratorHost, string[]> = {
  antigravity: [
    '请按以下步骤在 Antigravity 中安装并启用 Workstream 插件与 MCP 连接器：',
    '1. 安装并打开 Antigravity 桌面版（如未安装，从 https://antigravity.google 下载安装）。\n' +
      '2. 在 Rail 的 设置 → 宿主插件 中查看 Antigravity 状态；Rail 只会安装或更新指向 Workstream 的符号链接。' +
      '如果 ~/.gemini/config/plugins/harness-workstream 已是独立目录，Rail 不会原地覆盖，' +
      '请按提示手动更新该目录中的 Workstream 插件文件。',
    '3. 确认插件目录包含 plugin.json、mcp_config.json 与 mcp-server.mjs，' +
      '并在 Antigravity 的 Settings → Plugins / MCP 面板中确认 Workstream 插件已启用且 MCP 服务已连接。',
    '4. 新建 Antigravity 会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  'claude-code': [
    '请按以下步骤在 Claude Code 中安装并配置 Workstream 插件与 MCP 服务：',
    '1. 安装并登录 Claude Code 桌面版或 CLI（如未安装，从 https://claude.ai/download 或官方文档安装）。\n' +
      '2. 在 Rail 的 设置 → 宿主插件 中点击 Claude Code 右侧的 安装/修复；' +
      '如需手动安装，先执行 claude plugin marketplace add 指向 Workstream 插件包目录，' +
      '再执行 claude plugin install harness-workstream@harness-workstream --scope user。',
    '3. 在 Claude Code 中运行 /plugin 确认 harness-workstream 已启用，' +
      '再运行 /mcp 确认 workstream MCP 服务已连接（插件内的 .claude-plugin/plugin.json 已声明 stdio 入口）。',
    '4. 重新打开 Claude Code 会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  codex: [
    '请按以下步骤在 Codex Desktop 中安装并启用 Workstream 插件与 MCP 服务：',
    '1. 安装并登录 Codex Desktop（如未安装，从 https://openai.com/codex 下载安装，' +
      '或执行 npm install -g @openai/codex 安装 Codex CLI）。\n' +
      '2. 在 Rail 的 设置 → 宿主插件 中查看 Codex 状态；常规安装会把 Workstream 插件写入 Codex 插件缓存。' +
      '若缓存根目录是指向本地源码的符号链接，Rail 不会原地改写，请手动更新该目录，' +
      '并确认缓存目录包含 plugin.json、mcp.json、hooks.json 与 runtime/。',
    '3. 在 Codex Desktop 的 Plugins 面板中启用 Workstream，' +
      '并确认 MCP 面板显示 workstream 服务已通过 mcp.json 中的 stdio 入口连接。',
    '4. 新建 Codex 会话后输入 Workstream，选择要处理的 Git 仓库与项目，即可查看进度。'
  ],
  'grok-bot': [
    '请按以下步骤在 Grok Bot 桌面版安装并配置 Workstream MCP 连接器：',
    '1. 安装并登录 Grok Bot 桌面版（如未安装，从 https://grok.com 下载安装）。\n' +
      '2. 在 Rail 的 设置 → 宿主插件 中重新检测或修复 Grok Bot，' +
      '等待 Rail 生成包含本机 Node 与 Workstream MCP 入口的完整连接器 JSON 和 SKILL.md 路径。',
    '3. 打开 Grok Bot 桌面版的 Connect apps → Add custom connector，选择 JSON，' +
      '粘贴 Rail 生成并通过校验的 connector JSON（保留 mcpServers.workstream 的 stdio 配置），保存后确认连接器已连接。',
    '4. 在目标 Bot 中添加 workstream 技能，使用 Rail 给出的 SKILL.md 完整内容，' +
      '然后输入 Workstream，选择要处理的 Git 仓库与项目。'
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
