#!/usr/bin/env node
/**
 * watch-worker.mjs — Lightweight watcher for harness-workstream worker runs.
 *
 * Single-worker mode (backward compatible):
 *   node scripts/watch-worker.mjs <workerId> [--workspace <root>]
 *     [--interval-ms 1500] [--timeout-sec 900]
 *
 * Wave mode (2+ workerIds, or --mode barrier|first):
 *   node scripts/watch-worker.mjs <wrk1> <wrk2> ... [--workspace <root>]
 *     [--mode barrier|first] [--fail-fast|--no-fail-fast]
 *     [--tail-grace-sec 180] [--interval-ms 1500] [--timeout-sec 900]
 *
 * Repeated workerIds are watched and counted once.
 *
 * Exit codes:
 *   0  terminal status reached (single worker) / wave settled
 *      (all_completed, fail_fast, tail_grace, first_completed)
 *   1  usage error (missing workerId, invalid option value) or meta.json not
 *      found (unknown workerId / wrong --workspace)
 *   2  hard timeout (wave) or timed out while worker still running (single)
 *   3  orphan_dead: meta.json still says running but the worker pid is gone
 *      on 2 consecutive polls (meta.json is never modified)
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'interrupted']);
// Grace window for meta.json to appear after the watcher starts. spawn_worker
// writes meta.json synchronously before returning, so anything longer than a
// few seconds almost certainly means a bad workerId or workspace.
const META_GRACE_MS = 10_000;
const WAVE_MODES = new Set(['barrier', 'first']);
const ORPHAN_STRIKES = 2;
// setTimeout() treats longer delays as 1ms, which would turn polling into a busy loop.
const MAX_INTERVAL_MS = 2 ** 31 - 1;

/** true/false when the pid can be probed, null when it is unknown. */
function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function nextDeadStrikes(meta, strikes) {
  return meta.status === 'running' && isPidAlive(meta.pid) === false ? strikes + 1 : 0;
}

/**
 * After enough strikes, re-read meta.json: the server may have recorded the
 * terminal status just after the process exited. Returns the in-memory orphan
 * view, or null when the worker is not an orphan.
 */
function confirmOrphan(metaPath, strikes) {
  if (strikes < ORPHAN_STRIKES) return null;
  const fresh = readJsonSafe(metaPath);
  if (!fresh || fresh.status !== 'running' || isPidAlive(fresh.pid) !== false) return null;
  return { ...fresh, status: 'orphan_dead', failureReason: 'process_exited_unexpectedly' };
}

/** Parse a numeric option value; throws with a user-facing message when invalid. */
function parseNumber(flag, raw, { allowZero = false, max = Infinity } = {}) {
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  const inRange = Number.isFinite(value) && (allowZero ? value >= 0 : value > 0) && value <= max;
  if (!inRange) {
    const expected =
      (allowZero ? 'a number >= 0' : 'a number > 0') + (max === Infinity ? '' : ` and <= ${max}`);
    const got = raw === undefined ? 'no value' : JSON.stringify(raw);
    throw new Error(`invalid ${flag}: expected ${expected}, got ${got}`);
  }
  return value;
}

function parseArgs(argv) {
  const args = {
    workerIds: [],
    workspace: process.cwd(),
    intervalMs: '1500',
    timeoutSec: '900',
    mode: null, // resolved later: explicit flag wins, else barrier for 2+ ids
    failFast: null, // resolved later: default true
    tailGraceSec: '180',
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') {
      args.workspace = argv[++i];
    } else if (a === '--interval-ms') {
      args.intervalMs = argv[++i];
    } else if (a === '--timeout-sec') {
      args.timeoutSec = argv[++i];
    } else if (a === '--mode') {
      args.mode = argv[++i];
    } else if (a === '--fail-fast') {
      args.failFast = true;
    } else if (a === '--no-fail-fast') {
      args.failFast = false;
    } else if (a === '--tail-grace-sec') {
      args.tailGraceSec = argv[++i];
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    } else if (!a.startsWith('-')) {
      positional.push(a);
    }
  }
  args.workerIds = [...new Set(positional)];
  return args;
}

/** Kept apart from parseArgs so --help works alongside invalid values. */
function parseNumericOptions(args) {
  args.intervalMs = parseNumber('--interval-ms', args.intervalMs, { max: MAX_INTERVAL_MS });
  args.timeoutSec = parseNumber('--timeout-sec', args.timeoutSec);
  args.tailGraceSec = parseNumber('--tail-grace-sec', args.tailGraceSec, { allowZero: true });
}

function printUsage() {
  process.stderr.write(
    'Usage: node scripts/watch-worker.mjs <workerId> [--workspace <root>] [--interval-ms 1500] [--timeout-sec 900]\n' +
      '       node scripts/watch-worker.mjs <workerId...> [--workspace <root>] [--mode barrier|first]\n' +
      '         [--fail-fast|--no-fail-fast] [--tail-grace-sec 180] [--interval-ms 1500] [--timeout-sec 900]\n'
  );
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Candidate run/handoff locations in the multi-stream layout plus the legacy flat fallback. */
function workerRunContexts(workspaceRoot, workerId) {
  const dataDir = path.join(workspaceRoot, '.workstream');
  const candidates = [];
  const manifest = readJsonSafe(path.join(dataDir, 'workstreams.json'));
  if (manifest && Array.isArray(manifest.streams)) {
    const declared = manifest.streams
      .map((stream) => (stream && typeof stream.id === 'string' ? stream.id : null))
      .filter(Boolean);
    const active = typeof manifest.activeWorkstreamId === 'string' ? manifest.activeWorkstreamId : null;
    if (active && !declared.includes(active)) declared.unshift(active);
    const ordered = active ? [active, ...declared.filter((id) => id !== active)] : declared;
    for (const id of ordered) {
      if (!/^[A-Za-z0-9._-]+$/.test(id)) continue;
      const streamDir = path.join(dataDir, 'streams', id);
      candidates.push({
        metaPath: path.join(streamDir, 'runs', workerId, 'meta.json'),
        handoffsDir: path.join(streamDir, 'handoffs'),
      });
    }
  }
  candidates.push({
    metaPath: path.join(dataDir, 'runs', workerId, 'meta.json'),
    handoffsDir: path.join(dataDir, 'handoffs'),
  });
  const seen = new Set();
  return candidates.filter((candidate) => {
    if (seen.has(candidate.metaPath)) return false;
    seen.add(candidate.metaPath);
    return true;
  });
}

function resolveWorkerContext(workspaceRoot, workerId) {
  for (const context of workerRunContexts(workspaceRoot, workerId)) {
    if (readJsonSafe(context.metaPath)) return context;
  }
  return null;
}

function field(value, fallback = 'n/a') {
  if (value === null || value === undefined || value === '') return fallback;
  return String(value);
}

function resolveHandoffPath(meta, workerId, handoffsDir) {
  const conventional = path.join(handoffsDir, `${workerId}.json`);
  return (
    (meta && typeof meta.handoffPath === 'string' && meta.handoffPath) || conventional
  );
}

function workerSummaryLines(meta, workerId, handoffsDir) {
  const handoffPath = resolveHandoffPath(meta, workerId, handoffsDir);
  const record = readJsonSafe(handoffPath);
  const payload =
    record && record.handoff && typeof record.handoff === 'object' ? record.handoff : null;
  const handoffExists = handoffPath && fs.existsSync(handoffPath);

  return [
    `WORKER_ID=${field(meta && meta.workerId, workerId)}`,
    `TASK_ID=${field(meta && meta.taskId)}`,
    `STATUS=${field(meta && meta.status, 'timeout')}`,
    `FAILURE_REASON=${field(meta && meta.failureReason)}`,
    `PROVIDER=${field(meta && meta.provider)}`,
    `MODEL=${field(meta && meta.model)}`,
    `BRANCH=${field(meta && meta.branchName)}`,
    `SALIENT_SUMMARY=${field(payload && payload.salientSummary, meta && meta.latestActivity)}`,
    `HANDOFF_PATH=${handoffExists ? handoffPath : 'none'}`,
  ];
}

function emitSummary(meta, workerId, exitCode, handoffsDir) {
  process.stdout.write(workerSummaryLines(meta, workerId, handoffsDir).join('\n') + '\n');
  process.exit(exitCode);
}

/**
 * Single-worker watch — preserves the exact original stdout contract and
 * exit codes. Do not alter this path when extending wave mode.
 */
function watchSingle(args, workerId) {
  const intervalMs = args.intervalMs;
  const timeoutMs = args.timeoutSec * 1000;

  const workspaceRoot = path.resolve(args.workspace);
  let context = resolveWorkerContext(workspaceRoot, workerId);
  let metaPath = context ? context.metaPath : null;
  let handoffsDir = context ? context.handoffsDir : path.join(workspaceRoot, '.workstream', 'handoffs');

  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const metaDeadline = startedAt + Math.min(META_GRACE_MS, timeoutMs);
  let meta = context ? readJsonSafe(context.metaPath) : null;
  let deadStrikes = 0;

  const poll = () => {
    const now = Date.now();

    if (!meta) {
      const found = context ? context : resolveWorkerContext(workspaceRoot, workerId);
      const candidate = found ? readJsonSafe(found.metaPath) : null;
      if (found && candidate) {
        context = found;
        metaPath = found.metaPath;
        handoffsDir = found.handoffsDir;
        meta = candidate;
      } else if (now >= metaDeadline) {
        const searched = workerRunContexts(workspaceRoot, workerId).map((entry) => entry.metaPath);
        process.stderr.write(
          `watch-worker: meta.json not found for ${workerId} at ${searched.join(', ')}\n`
        );
        process.exit(1);
      }
    } else {
      // Re-read each poll so terminal transitions are observed promptly.
      meta = readJsonSafe(metaPath) || meta;
      if (TERMINAL_STATUSES.has(meta.status)) {
        emitSummary(meta, workerId, 0, handoffsDir);
        return;
      }
      deadStrikes = nextDeadStrikes(meta, deadStrikes);
      const orphan = confirmOrphan(metaPath, deadStrikes);
      if (orphan) {
        emitSummary(orphan, workerId, 3, handoffsDir);
        return;
      }
      if (now >= deadline) {
        emitSummary(meta, workerId, 2, handoffsDir);
        return;
      }
    }

    setTimeout(poll, intervalMs);
  };

  poll();
}

function classifyReason(counts) {
  if (counts.completed === counts.total) return 'all_completed';
  if (counts.failed + counts.interrupted > 0) return 'fail_fast';
  return 'tail_grace';
}

function emitWave(workerIds, metas, reason, exitCode, handoffsDirs) {
  const counts = { total: workerIds.length, completed: 0, failed: 0, interrupted: 0, running: 0 };
  for (const meta of metas) {
    if (meta && meta.status === 'completed') counts.completed += 1;
    else if (meta && (meta.status === 'failed' || meta.status === 'orphan_dead')) counts.failed += 1;
    else if (meta && meta.status === 'interrupted') counts.interrupted += 1;
    else counts.running += 1;
  }

  const lines = [
    `WAVE_MODE=${WAVE_MODE}`,
    `WAVE_REASON=${reason}`,
    `WAVE_TOTAL=${counts.total}`,
    `WAVE_COMPLETED=${counts.completed}`,
    `WAVE_FAILED=${counts.failed}`,
    `WAVE_RUNNING=${counts.running + counts.interrupted}`,
    '---',
  ];
  workerIds.forEach((workerId, i) => {
    const meta = metas[i] || null;
    const handoffsDir = Array.isArray(handoffsDirs)
      ? handoffsDirs[i]
      : handoffsDirs;
    lines.push(...workerSummaryLines(meta, workerId, handoffsDir));
    lines.push('---');
  });
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(exitCode);
}

let WAVE_MODE = 'barrier';

/**
 * Wave watch — one watcher for 2+ workers. Modes:
 *   barrier (default): exit when all reach terminal status, on fail-fast,
 *     tail-grace expiry after the first completion, or hard timeout.
 *   first:             exit 0 as soon as any worker reaches a terminal
 *     status (reason first_completed or fail_fast).
 */
function watchWave(args, workerIds) {
  WAVE_MODE = WAVE_MODES.has(args.mode) ? args.mode : 'barrier';
  const failFast = args.failFast !== false;
  const tailGraceMs = args.tailGraceSec * 1000; // 0 disables tail grace
  const intervalMs = args.intervalMs;
  const timeoutMs = args.timeoutSec * 1000;

  const workspaceRoot = path.resolve(args.workspace);
  const defaultHandoffsDir = path.join(workspaceRoot, '.workstream', 'handoffs');

  const states = workerIds.map((workerId) => ({
    workerId,
    context: null,
    metaPath: null,
    handoffsDir: defaultHandoffsDir,
    meta: null,
    missing: false,
    deadStrikes: 0,
  }));

  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const metaDeadline = startedAt + Math.min(META_GRACE_MS, timeoutMs);
  let firstCompletedAt = null;

  const poll = () => {
    const now = Date.now();
    const metas = states.map((s) => {
      if (!s.context) {
        const found = resolveWorkerContext(workspaceRoot, s.workerId);
        if (found) {
          s.context = found;
          s.metaPath = found.metaPath;
          s.handoffsDir = found.handoffsDir;
        }
      }
      // Re-read each poll so terminal transitions are observed promptly.
      const fresh = s.metaPath ? readJsonSafe(s.metaPath) : null;
      if (fresh) s.meta = fresh;
      return s.meta;
    });

    // meta.json grace: every worker must have a meta file before we settle.
    for (const s of states) {
      if (!s.meta && !s.missing && now >= metaDeadline) {
        s.missing = true;
      }
    }
    if (states.some((s) => s.missing)) {
      const missingIds = states.filter((s) => s.missing).map((s) => s.workerId);
      const searched = states
        .filter((s) => s.missing)
        .flatMap((s) => workerRunContexts(workspaceRoot, s.workerId).map((entry) => entry.metaPath));
      process.stderr.write(
        `watch-worker: meta.json not found for ${missingIds.join(', ')} at ${searched.join(', ')}\n`
      );
      process.exit(1);
    }

    const statuses = metas.map((m) => (m && m.status) || 'pending');
    const allTerminal = statuses.every((s) => TERMINAL_STATUSES.has(s));
    const anyFailed = statuses.some((s) => s === 'failed' || s === 'interrupted');
    const anyCompleted = statuses.some((s) => s === 'completed');
    const handoffsDirs = states.map((s) => s.handoffsDir);

    // mode=first: any terminal status settles the wave immediately.
    if (WAVE_MODE === 'first' && statuses.some((s) => TERMINAL_STATUSES.has(s))) {
      const reason = anyFailed ? 'fail_fast' : 'first_completed';
      emitWave(workerIds, metas, reason, 0, handoffsDirs);
      return;
    }

    if (allTerminal) {
      emitWave(workerIds, metas, 'all_completed', 0, handoffsDirs);
      return;
    }

    if (failFast && anyFailed) {
      emitWave(workerIds, metas, 'fail_fast', 0, handoffsDirs);
      return;
    }

    const orphans = states.map((s) => {
      if (!s.meta || !s.metaPath) return null;
      s.deadStrikes = nextDeadStrikes(s.meta, s.deadStrikes);
      return confirmOrphan(s.metaPath, s.deadStrikes);
    });
    if (orphans.some(Boolean)) {
      const view = metas.map((m, i) => orphans[i] || m);
      emitWave(workerIds, view, 'orphan_dead', 3, handoffsDirs);
      return;
    }

    // Tail grace: once the first worker completes, allow a bounded window
    // for stragglers before settling the wave without them.
    if (tailGraceMs > 0) {
      if (anyCompleted && firstCompletedAt === null) {
        firstCompletedAt = now;
      }
      if (firstCompletedAt !== null && now - firstCompletedAt >= tailGraceMs) {
        emitWave(workerIds, metas, 'tail_grace', 0, handoffsDirs);
        return;
      }
    }

    if (now >= deadline) {
      emitWave(workerIds, metas, 'timeout', 2, handoffsDirs);
      return;
    }

    setTimeout(poll, intervalMs);
  };

  poll();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }
  if (args.workerIds.length === 0) {
    printUsage();
    process.exit(1);
  }

  try {
    parseNumericOptions(args);
  } catch (err) {
    process.stderr.write(`watch-worker: ${err.message}\n`);
    printUsage();
    process.exit(1);
  }

  // Single worker without an explicit wave mode keeps the original contract.
  const isWave = args.workerIds.length > 1 || args.mode !== null;
  if (!isWave) {
    watchSingle(args, args.workerIds[0]);
    return;
  }
  if (args.mode !== null && !WAVE_MODES.has(args.mode)) {
    process.stderr.write(`watch-worker: unknown --mode "${args.mode}" (expected barrier|first)\n`);
    printUsage();
    process.exit(1);
  }
  watchWave(args, args.workerIds);
}

main();
