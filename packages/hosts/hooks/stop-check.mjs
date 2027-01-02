#!/usr/bin/env node
/**
 * Stop lifecycle hook for harness-workstream.
 *
 * When an active Workstream orchestrator finishes a turn and continuationActive
 * is false, checks whether unacknowledged completed/failed workers exist and
 * prompts the Orchestrator once to review handoffs and update tasks/ledger.
 * Fails open ({}) immediately for all inactive conversations.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, isOrchestrator, locateWorkstream, pluginDataDir } from './plugin-data.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function findWorkstreamDir(conversationId, workspacePaths = []) {
  const candidates = [];
  for (const ws of workspacePaths) {
    if (typeof ws === 'string' && ws.length > 0) {
      candidates.push(path.join(ws, DATA_DIR));
    }
  }
  const registryPath = path.join(pluginDataDir(), 'active-orchestrators.json');
  if (fs.existsSync(registryPath)) {
    try {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      if (reg && reg[conversationId]) {
        candidates.push(reg[conversationId]);
      }
    } catch {
      // Ignore
    }
  }
  for (const dir of candidates) {
    const located = locateWorkstream(dir);
    if (!fs.existsSync(located.stateFile)) continue;
    try {
      const state = JSON.parse(fs.readFileSync(located.stateFile, 'utf8'));
      if (isOrchestrator(state, conversationId)) {
        return located.streamDir;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Keep aligned with server/task-label.ts. */
function taskLabel(workstreamDir, taskId) {
  const project = readJson(path.join(workstreamDir, 'state.json'))?.githubProject;
  const issue = readJson(path.join(workstreamDir, 'tasks', String(taskId), 'task.json'))?.githubIssue;
  if (!issue?.number || !project?.enabled) return taskId;
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  return same(issue.owner, project.owner) && same(issue.repo, project.repo)
    ? `TASK-${issue.number}` : `${issue.owner}/${issue.repo}#${issue.number}`;
}

function inspectWorkers(workstreamDir) {
  const runsDir = path.join(workstreamDir, 'runs');
  const result = { runningCount: 0, unackedCompleted: [], unackedFailed: [] };
  if (!fs.existsSync(runsDir)) return result;
  const state = readJson(path.join(workstreamDir, 'state.json'));
  const activeSource = state?.taskSource || (state?.githubProject?.enabled ? 'github_project' : 'native');
  for (const entry of fs.readdirSync(runsDir)) {
    const metaPath = path.join(runsDir, entry, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      // Workers of the hidden task source are not listable, so the Orchestrator could never acknowledge them.
      if (meta.taskSource && meta.taskSource !== activeSource) continue;
      if (meta.status === 'running') {
        result.runningCount += 1;
      } else if (!meta.orchestratorNotified && (meta.status === 'failed' ||
        (meta.status === 'interrupted' && meta.failureReason === 'process_exited_unexpectedly'))) {
        result.unackedFailed.push(meta);
      } else if (meta.status === 'completed' && !meta.orchestratorNotified) {
        result.unackedCompleted.push(meta);
      }
    } catch {
      // Ignore
    }
  }
  return result;
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw.trim()) {
      process.stdout.write('{}');
      return;
    }
    const payload = JSON.parse(raw);
    if (payload?.continuationActive !== false) {
      process.stdout.write('{}');
      return;
    }
    const conversationId = payload?.conversationId;
    const workspacePaths = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];
    if (!conversationId) {
      process.stdout.write('{}');
      return;
    }
    const wsDir = findWorkstreamDir(conversationId, workspacePaths);
    if (!wsDir) {
      process.stdout.write('{}');
      return;
    }
    const { runningCount, unackedCompleted, unackedFailed } = inspectWorkers(wsDir);
    const formatWorker = (w) =>
      `${w.workerId} (${taskLabel(wsDir, w.taskId)}: ${w.status}${w.failureReason ? `/${w.failureReason}` : ''})`;
    if (unackedFailed.length > 0) {
      const summary = unackedFailed.slice(0, 5).map(formatWorker).join(', ');
      const resume = unackedFailed.some((w) => w.status === 'interrupted')
        ? ' Resume unexpectedly interrupted workers with send_worker_message.' : '';
      process.stdout.write(JSON.stringify({
        decision: 'continue',
        reason: `Fail-Fast! Unreviewed worker failure(s): ${summary}.${resume} Inspect the failure handoff/logs, decide whether to retry or escalate, update task statuses and ledger/progress.json, and post a concise update if the user needs to know.`,
      }));
      return;
    }
    if (runningCount > 0) {
      process.stdout.write('{}');
      return;
    }
    if (unackedCompleted.length > 0) {
      const summary = unackedCompleted.slice(0, 5).map(formatWorker).join(', ');
      process.stdout.write(JSON.stringify({
        decision: 'continue',
        reason: `Unreviewed worker completion(s): ${summary}. Review their handoff/logs, update task statuses and ledger/progress.json, and post a concise update if the user needs to know.`,
      }));
      return;
    }
    process.stdout.write('{}');
  } catch {
    process.stdout.write('{}');
  }
}

main();
