// Ship the same offline runtimes as the standalone plugins. Only stage build
// output here: never package workspace links, local settings or plugin caches.
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root, stageRuntime } from '../../../packages/hosts/scripts/lib/stage-runtime.mjs'

const output = fileURLToPath(new URL('../out/workstream/', import.meta.url))
const hosts = join(output, 'hosts')
rmSync(output, { recursive: true, force: true })
mkdirSync(hosts, { recursive: true })

function copyFiles(folder, files) {
  for (const file of files) {
    cpSync(join(root, folder, file), join(hosts, folder, file), { recursive: true })
  }
}

copyFiles('.', [
  'plugin.json', 'assets/logo.svg', 'agents', 'rules', 'skills', 'hooks', 'hooks.json',
  'mcp_config.json', 'LICENSE', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
  'claude-code/mcp-server.mjs', 'claude-code/hook.mjs', 'claude-code/hooks.json', 'claude-code/dist'
])
for (const [folder, label, files, extras] of [
  ['codex/harness-workstream', 'Codex', ['assets/logo.svg', 'hooks', 'mcp.json'], ['hooks']],
  ['grok-bot', 'Grok Bot', [], []]
]) {
  copyFiles(folder, ['plugin.json', 'mcp/server.mjs', 'skills', ...files])
  stageRuntime(join(root, folder), join(hosts, folder, 'runtime'), label, extras)
}

// Antigravity's hooks and probe use the sibling core/dist and ui/dist layout.
// Its entry must work outside the monorepo without the @rail/core workspace link.
const core = join(output, 'core')
stageRuntime(root, core, 'Antigravity')
mkdirSync(join(output, 'ui'))
renameSync(join(core, 'dist/ui'), join(output, 'ui/dist'))
renameSync(join(core, 'dist/server'), join(core, 'server'))
rmSync(join(core, 'dist'), { recursive: true })
renameSync(join(core, 'server'), join(core, 'dist'))
writeFileSync(join(hosts, 'mcp-server.mjs'), "import '../core/dist/index.js'\n")
