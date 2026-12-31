import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function runHook(script, payload) {
  const file = fileURLToPath(new URL(`../runtime/hooks/${script}.mjs`, import.meta.url));
  const result = spawnSync(process.execPath, [file], {
    input: JSON.stringify(payload), encoding: 'utf8',
    env: { ...process.env, WORKSTREAM_HOST: 'codex' },
  });
  return result.status === 0 ? JSON.parse(result.stdout) : {};
}

// 补丁可能同时修改计划和源码，逐个路径交给共享规则判断。
function editPaths(tool, input) {
  if (tool === 'apply_patch') {
    const patch = typeof input === 'string' ? input : input?.command ?? input?.patch ?? input?.input;
    if (typeof patch === 'string') {
      return Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm), m => m[1].trim());
    }
  }
  if (['write_file', 'edit_file', 'Write', 'Edit', 'apply_patch'].includes(tool)) {
    return [input?.path ?? input?.Path ?? input?.file_path];
  }
  return [];
}

function adapt(event) {
  const { hook_event_name: hookEventName, cwd, session_id: conversationId } = event;
  if (typeof conversationId !== 'string' || !conversationId.trim() || !path.isAbsolute(cwd)) return {};
  const workspacePaths = [...new Set([event.workspace_cwd ?? cwd, ...(event.workspace_roots ?? [])])];
  if (!workspacePaths.every(dir => path.isAbsolute(dir))) return {};
  const payload = { hookEventName, conversationId, workspacePaths };

  if (hookEventName === 'SessionStart') {
    runHook('track-workspace', payload);
  } else if (hookEventName === 'PreToolUse' && !event.tool_target_is_remote) {
    for (const file of editPaths(event.tool_name, event.tool_input)) {
      if (typeof file !== 'string' || !file) continue;
      const toolCall = { name: 'edit_file', args: { path: path.resolve(cwd, file) } };
      const result = runHook('pre-tool-use', { ...payload, toolCall, workstreamOnly: event.tool_name === 'apply_patch' });
      if (result.decision === 'deny') {
        return { hookSpecificOutput: {
          hookEventName, permissionDecision: 'deny', permissionDecisionReason: result.reason,
        } };
      }
    }
  } else if (hookEventName === 'Stop' && event.stop_hook_active === false) {
    const result = runHook('stop-check', { ...payload, continuationActive: false });
    if (result.decision === 'continue') return { decision: 'block', reason: result.reason };
  }
  return {};
}

let output = {};
try {
  if (!Object.hasOwn(process.env, 'WORKSTREAM_WORKER_ID')) {
    output = adapt(JSON.parse(readFileSync(0, 'utf8')));
  }
} catch {
  // 输入异常或共享脚本不可用时放行。
}
process.stdout.write(JSON.stringify(output));
