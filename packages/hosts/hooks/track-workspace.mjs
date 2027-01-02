#!/usr/bin/env node
/**
 * Workspace tracker hook for harness-workstream.
 *
 * Runs on SessionStart and PreInvocation. Reads stdin JSON with
 * { conversationId, workspacePaths } and maintains the machine-global
 * active-context.json so the MCP server can resolve which project a
 * conversation is bound to.
 *
 * On the first PreInvocation of a turn in an active orchestrator conversation,
 * it also injects the guidance for the selected delegation mode, once per mode
 * change.
 *
 * Otherwise outputs {}. Always exits 0 (fail-open, fast).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HOST_DESCRIPTOR, isDisallowedWorkspaceRoot, isOrchestrator, locateWorkstream, pluginDataDir, PROFILES_FILE } from './plugin-data.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
    setTimeout(() => resolve(data), 4000).unref();
  });
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

const MODE_MESSAGES = {
  balanced: [
    'Workstream Orchestration Mode: balanced. Delegate cross-module or multi-file research/root-cause investigation to a research worker.',
    'Keep plan.md focused on goals, constraints, and acceptance criteria (avoid duplicating full specs in spawn_worker prompt).',
    'Route large or multi-file deliverables (PR, local branch, or changed files) through an independent review worker before presenting for approval.',
  ].join('\n'),
  extreme: [
    'Workstream Orchestration Mode: extreme. Delegate ALL reading/investigation of project files to a research worker instead of reading large files in the Orchestrator.',
    'Keep plan.md to a minimal 5-8 line validation contract (spawn_worker auto-inlines plan.md).',
    'Route every deliverable through an independent review worker and review only its PASS/REJECT summary.',
  ].join('\n'),
};

function isWorkspacePath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return false;
  const root = path.resolve(value);
  if (isDisallowedWorkspaceRoot(root)) return false;
  return fs.statSync(root, { throwIfNoEntry: false })?.isDirectory() === true;
}

function activeWorkstreamDir(dataDir, conversationId, workspacePaths, workspaceRoot) {
  // Explicit host paths constrain the search. Stale registrations outside
  // that set must never supply a different project's instructions.
  const candidates = new Set(workspacePaths.map((ws) => path.resolve(ws, DATA_DIR)));
  if (!candidates.size) {
    const registered = readJsonSafe(path.join(dataDir, 'active-orchestrators.json'), null)?.[conversationId];
    if (workspaceRoot) candidates.add(path.resolve(workspaceRoot, DATA_DIR));
    if (isWorkspacePath(registered)) candidates.add(path.resolve(registered));
  }
  const matches = [...candidates].filter((dir) => {
    const state = readJsonSafe(locateWorkstream(dir).stateFile, null);
    return isOrchestrator(state, conversationId);
  });
  return matches.length === 1 ? matches[0] : null;
}

function readMode(dir, file = 'profiles.json') {
  const mode = readJsonSafe(path.join(dir, file), null)?.delegationMode;
  return ['default', 'balanced', 'extreme'].includes(mode) ? mode : null;
}

function delegationModeResult(dataDir, conversationId, workstreamDir) {
  if (!workstreamDir) return {};

  const mode = readMode(workstreamDir, PROFILES_FILE) ?? readMode(dataDir) ?? 'default';
  const message = mode === 'balanced' || mode === 'extreme' ? MODE_MESSAGES[mode] : null;
  const statePath = path.join(dataDir, 'mode-inject-state.json');
  const stored = readJsonSafe(statePath, {});
  const injected = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};

  if (!message) {
    if (conversationId in injected) {
      delete injected[conversationId];
      writeJsonAtomic(statePath, injected);
    }
    return {};
  }
  // A legacy mode string has no directory, so re-inject once to establish it.
  const previous = injected[conversationId];
  if (previous?.workstreamDir === workstreamDir && previous.mode === mode) return {};
  injected[conversationId] = { workstreamDir, mode };
  writeJsonAtomic(statePath, injected);
  return { injectSteps: [{ systemMessage: { systemMessage: message } }] };
}

function trackWorkspace(payload) {
  if (HOST_DESCRIPTOR.workspaceMode === 'picker') return {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const { conversationId = null, workspacePaths = [], invocationNum = 0 } = payload;
  if (conversationId !== null && (typeof conversationId !== 'string' || !conversationId.trim())) return {};
  // Invalid explicit paths must never fall back to another project's registration.
  if (!Array.isArray(workspacePaths) || !workspacePaths.every(isWorkspacePath)) return {};

  const dataDir = pluginDataDir();
  const activeContextPath = path.join(dataDir, 'active-context.json');
  let workspaceRoot = workspacePaths[0] ?? null;
  if (!workspaceRoot && conversationId) {
    const mapped = readJsonSafe(path.join(dataDir, 'conversation-workspaces.json'), null)?.[conversationId];
    if (mapped !== undefined && !isWorkspacePath(mapped)) return {};
    workspaceRoot = mapped ?? null;
  }

  // Even a first conversation needs an explicit null root when unbound.
  // A missing context lets model-side tools fall back to the server's cwd.
  if (workspaceRoot || conversationId || fs.existsSync(activeContextPath)) {
    writeJsonAtomic(activeContextPath, {
      workspaceRoot: workspaceRoot ? path.resolve(workspaceRoot) : null,
      conversationId,
      updatedAt: new Date().toISOString(),
    });
  }

  // protojson may omit zero values, so a missing invocationNum means 0.
  if (payload.hookEventName === 'PreInvocation' && invocationNum === 0 && conversationId) {
    const dir = activeWorkstreamDir(dataDir, conversationId, workspacePaths, workspaceRoot);
    return delegationModeResult(dataDir, conversationId, dir);
  }
  return {};
}

async function main() {
  let result = {};
  try {
    result = trackWorkspace(JSON.parse(await readStdin()));
  } catch {
    // Fail-open: never block the host.
  }
  process.stdout.write(JSON.stringify(result));
}

main();
