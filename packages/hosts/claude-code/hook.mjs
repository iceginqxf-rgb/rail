#!/usr/bin/env node
/**
 * Claude Code entry point for the shared lifecycle hooks.
 *
 * Translates a Claude Code hook payload to the contract of hooks/*.mjs, runs
 * the matching script and translates its answer back. The rules live only in
 * hooks/, which Antigravity calls directly.
 *
 * Fails open: every problem prints {} and exits 0.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// As in mcp-server.mjs. The scripts in hooks/ inherit it.
process.env.WORKSTREAM_HOST = 'claude-code';

const EDIT_TOOLS = { Write: 'write_file', Edit: 'edit_file', NotebookEdit: 'edit_file' };

const EVENTS = {
  SessionStart: {
    script: 'track-workspace.mjs',
    input: () => ({ hookEventName: 'SessionStart' }),
    output: () => ({}),
  },
  UserPromptSubmit: {
    script: 'track-workspace.mjs',
    input: () => ({ hookEventName: 'PreInvocation', invocationNum: 0 }),
    output: (result) => {
      const text = (result.injectSteps ?? [])
        .map((step) => step?.systemMessage?.systemMessage)
        .filter(Boolean)
        .join('\n');
      return text ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } } : {};
    },
  },
  PreToolUse: {
    script: 'pre-tool-use.mjs',
    input: (payload) => {
      const name = EDIT_TOOLS[payload.tool_name];
      // agent_id marks a subagent. Subagents do the delegated work, so only
      // the main conversation is guarded.
      if (!name || payload.agent_id) return null;
      const { file_path: filePath, notebook_path: notebookPath } = payload.tool_input ?? {};
      return { toolCall: { name, args: { Path: filePath ?? notebookPath } } };
    },
    output: (result) =>
      result.decision === 'deny'
        ? {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: result.reason,
            },
          }
        : {},
  },
  Stop: {
    script: 'stop-check.mjs',
    // Only an explicit false may continue the turn, as in stop-check.mjs.
    input: (payload) => ({ continuationActive: payload.stop_hook_active }),
    output: (result) => (result.decision === 'continue' ? { decision: 'block', reason: result.reason } : {}),
  },
};

async function readStdin() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/**
 * The project first, as the server resolves it. After it come the session worktrees of the same
 * repository, whose source files the Orchestrator must not edit either.
 */
async function workspacePaths(dirs) {
  try {
    const { gitCheckout, projectRoot } = await import('../../core/dist/project-root.js');
    const project = projectRoot(dirs[0]);
    const main = gitCheckout(project)?.main;
    const worktrees = dirs.map(gitCheckout).filter((c) => c && c.main === main && c.top !== main).map((c) => c.top);
    return [...new Set([project, ...worktrees])];
  } catch {
    return dirs.slice(0, 1);
  }
}

async function translate(payload) {
  const event = EVENTS[payload?.hook_event_name];
  const dataDir = process.env.CLAUDE_PLUGIN_DATA;
  // A claude worker loads this plugin too, but it never orchestrates.
  if (!event || !dataDir || process.env.WORKSTREAM_WORKER_ID) return {};
  const input = event.input(payload);
  if (!input) return {};

  // cwd follows `cd` and worktrees. The project directory stays where the
  // session started, which is also where the MCP server looks.
  const dirs = [process.env.CLAUDE_PROJECT_DIR, payload.cwd].filter(Boolean);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL(`../hooks/${event.script}`, import.meta.url))], {
    input: JSON.stringify({
      conversationId: payload.session_id,
      workspacePaths: await workspacePaths(dirs),
      ...input,
    }),
    encoding: 'utf8',
    env: { ...process.env, WORKSTREAM_DATA_DIR: dataDir },
    timeout: 8000,
  });
  return event.output(JSON.parse(child.stdout));
}

let result = {};
try {
  result = await translate(JSON.parse(await readStdin()));
} catch {
  // Fail open.
}
process.stdout.write(JSON.stringify(result));
