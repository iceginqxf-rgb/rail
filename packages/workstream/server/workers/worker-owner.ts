import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isNativeWorker, type WorkerRunMeta } from '../types.js';
import type { WorkstreamStore } from '../storage.js';
import { pidMayBeAlive } from './worktree-cleanup.js';

const HOST_FILE = 'host.pid';
const RELEASE_FILE = 'release';
const RELEASE_TIMEOUT_MS = 6000;

function readMarker(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

function ownerMarker(runDir: string) {
  return readMarker(path.join(runDir, HOST_FILE));
}

function ownerPid(marker: string | null): number | null {
  if (!marker || !/^(server:)?[1-9]\d*$/.test(marker)) return null;
  const pid = Number(marker.replace(/^server:/, ''));
  return Number.isSafeInteger(pid) ? pid : null;
}

// Probe all owners in one ps invocation per refresh. null means absent, undefined means unknown.
function probe(pids: number[], field: 'command' | 'lstart' = 'command') {
  const result = new Map<number, string | null>();
  const live = [...new Set(pids)].filter(pid => {
    try {
      return process.kill(pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') result.set(pid, null);
      return false;
    }
  });
  if (!live.length) return result;
  try {
    const rows = execFileSync('ps', ['-ww', '-o', `pid=,${field}=`, '-p', live.join(',')], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const row of rows.split('\n')) {
      const match = row.trim().match(/^(\d+)\s+(.+)$/);
      if (match) result.set(Number(match[1]), match[2]);
    }
  } catch {
    // ps failure cannot establish that any live PID was reused.
  }
  return result;
}

function ownerGone(marker: string, runDir: string, command: string | null | undefined) {
  if (!command) return command === null;
  if (marker.startsWith('server:')) return marker !== SERVER && !command.includes('server/index.js');
  return !/worker-host\.[jt]s\b/.test(command) || !command.includes(path.basename(runDir));
}

export function readHost(runDir: string): number | null {
  const marker = ownerMarker(runDir);
  const pid = ownerPid(marker);
  return marker && pid && !ownerGone(marker, runDir, probe([pid]).get(pid)) ? pid : null;
}

// A stop can reach disk before the CLI exits. Without a verified owner,
// a PID started after the stop belongs to an unrelated process.
export function hasLiveInterruptedCli(meta: WorkerRunMeta): boolean {
  // Older reconciled records retained the PID even after proving the CLI was gone.
  if (meta.failureReason === 'process_exited_unexpectedly') return false;
  const { pid } = meta;
  if (meta.status !== 'interrupted' || !pid || pid < 1 || !Number.isSafeInteger(pid)) return false;
  const start = probe([pid], 'lstart').get(pid);
  if (start === null) return false; // ESRCH
  // An unknown or unparseable start time cannot prove PID reuse.
  return start === undefined || !(Date.parse(start) > Date.parse(meta.finishedAt ?? meta.updatedAt));
}

function clearOwner(runDir: string, marker: string) {
  if (ownerMarker(runDir) === marker) fs.rmSync(path.join(runDir, HOST_FILE), { force: true });
}

const SERVER = `server:${process.pid}`;

export function clearServer(runDir: string) {
  clearOwner(runDir, SERVER);
}

export function claimServer(runDir: string) {
  claim(runDir, SERVER);
}

export function claimHost(runDir: string) {
  const marker = String(process.pid);
  claim(runDir, marker);
  process.once('exit', code => {
    if (code === 0) clearOwner(runDir, marker);
  });
}

function claim(runDir: string, marker: string) {
  const previous = ownerMarker(runDir);
  if (previous === marker) return;
  if (previous && !readHost(runDir)) clearOwner(runDir, previous);
  try {
    fs.writeFileSync(path.join(runDir, HOST_FILE), marker, { flag: 'wx' });
  } catch {
    throw new Error(`Worker ${path.basename(runDir)} is already being resumed.`);
  }
}

export function reconcileWorkers(store: WorkstreamStore, workers: WorkerRunMeta[]) {
  const candidates = workers.flatMap(meta => {
    if (isNativeWorker(meta) || !meta.pid || meta.pid < 1 || !Number.isSafeInteger(meta.pid)) return [];
    const runDir = store.workerRunDir(meta.workerId);
    const marker = ownerMarker(runDir);
    const owner = ownerPid(marker);
    return marker && owner && marker !== SERVER ? [{ meta, runDir, marker, owner, pid: meta.pid }] : [];
  });
  const owners = probe(candidates.map(c => c.owner));
  for (const { meta, runDir, marker, owner, pid } of candidates) {
    if (!ownerGone(marker, runDir, owners.get(owner))) continue;
    // A CLI can rename itself. Only a process started after the PID was saved proves reuse.
    const start = probe([pid], 'lstart').get(pid);
    if (start !== null && !(start && Date.parse(start) > Date.parse(meta.updatedAt))) continue;
    const current = store.readWorkerMeta(meta.workerId);
    if (!current) continue;
    if (current.status !== 'running' || current.pid !== pid || current.updatedAt !== meta.updatedAt ||
        ownerMarker(runDir) !== marker || fs.existsSync(path.join(runDir, RELEASE_FILE))) {
      Object.assign(meta, current);
      continue;
    }
    const finishedAt = new Date().toISOString();
    const interrupted: WorkerRunMeta = {
      ...current, status: 'interrupted', failureReason: 'process_exited_unexpectedly', pid: null,
      latestActivity: 'Worker interrupted unexpectedly. Resume with send_worker_message.',
      finishedAt, updatedAt: finishedAt, orchestratorNotified: false,
    };
    store.saveWorkerMeta(interrupted, { preserveUpdatedAt: true });
    store.appendWorkerEvent(meta.workerId, { type: 'interrupted', reason: interrupted.failureReason });
    clearOwner(runDir, marker);
    Object.assign(meta, interrupted);
  }
}

export function isReleaseRequested(runDir: string, childPid: number | undefined): boolean {
  const pid = Number(readMarker(path.join(runDir, RELEASE_FILE)));
  return pid === process.pid || pid === childPid;
}

export interface WorkerOwner {
  host: number | null;
  child: number | null;
}

/** Another process that runs this worker now, or null. */
export function findOwner(runDir: string, childPid: number | null | undefined): WorkerOwner | null {
  const host = readHost(runDir);
  const child = childPid && pidMayBeAlive(childPid) ? childPid : null;
  return (host && host !== process.pid) || child ? { host, child } : null;
}

/**
 * Has the owner end the CLI, and waits until both are gone and the last output is saved, so that
 * two CLIs never share a worktree.
 */
export async function releaseWorker(runDir: string, { host, child }: WorkerOwner): Promise<void> {
  const file = path.join(runDir, RELEASE_FILE);
  fs.writeFileSync(file, String(host ?? child));
  try {
    const hostFile = path.join(runDir, HOST_FILE);
    const deadline = Date.now() + RELEASE_TIMEOUT_MS;
    while (pidMayBeAlive(child) || (host && ownerPid(readMarker(hostFile)) === host && pidMayBeAlive(host))) {
      if (Date.now() > deadline) {
        throw new Error(`Worker ${path.basename(runDir)} is still running in another session. Its process ${child ?? host} did not stop.`);
      }
      await delay(50);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
}
