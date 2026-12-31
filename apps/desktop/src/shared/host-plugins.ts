import type { HostBrand, OrchestratorHost } from '@rail/core/host-types'

export interface GrokBotSetup {
  connectorJson: string
  skillPath: string
  setupPrompt: string
}

export interface HostPluginStatus {
  id: OrchestratorHost
  displayName: string
  brand: HostBrand
  installState: 'synced' | 'outdated' | 'not_installed' | 'broken'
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
  setup?: GrokBotSetup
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

export function buildGrokBotSetupPrompt({ connectorJson, skillPath }: Pick<GrokBotSetup, 'connectorJson' | 'skillPath'>): string {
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
