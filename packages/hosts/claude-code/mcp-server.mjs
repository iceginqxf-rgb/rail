#!/usr/bin/env node
/**
 * Claude Code entry point for the shared MCP server (../core/dist/index.js).
 *
 * Claude Code starts one server per session and marks its environment with that
 * session. Workers inherit the server's environment, so the marks are removed
 * here: a claude worker is a session of its own, not part of the Orchestrator's.
 */
import fs from 'node:fs';
import process from 'node:process';

const SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_PLUGIN_DATA',
  'CLAUDE_PLUGIN_ROOT',
  'CLAUDE_PROJECT_DIR',
];

const server = new URL('../../core/dist/index.js', import.meta.url);

if (process.env.WORKSTREAM_WORKER_ID) {
  // A claude worker loads this plugin too. It must not get orchestration tools,
  // which would create a second workstream inside its worktree.
  process.exit(0);
}
if (!fs.existsSync(server)) {
  console.error('harness-workstream is not built. Run "pnpm install --frozen-lockfile && pnpm build" in the plugin folder.');
  process.exit(1);
}
// The project's data is shared with Antigravity. The host decides whose Worker settings apply.
process.env.WORKSTREAM_HOST = 'claude-code';
// Claude prepares sessions ahead of time in a temporary folder, and fills in the manifest's
// value there. The variable of the process itself names the folder the person chose.
if (process.env.CLAUDE_PROJECT_DIR) process.env.WORKSTREAM_PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR;
for (const name of SESSION_VARS) delete process.env[name];
await import(server.href);
// Read once by the server. A worker testing this repository must not inherit them.
delete process.env.WORKSTREAM_PROJECT_DIR;
delete process.env.WORKSTREAM_HOST;
