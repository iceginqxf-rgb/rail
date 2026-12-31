import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { pidMayBeAlive } from './workers/worktree-cleanup.js';

export type Unlock = () => void;
const TIMEOUT_MS = 5000;

// Stage an exclusive owner file and publish the non-empty directory atomically.
// A stale-lock cleaner can only unlink the exact marker it observed, never a
// successor's marker. An empty directory after a crash can be replaced directly.
export function prepareFileLock(workstreamDir: string, name: string) {
  const locks = path.join(workstreamDir, 'locks');
  fs.mkdirSync(locks, { recursive: true });
  const slot = path.join(locks, name + '.lock');
  const candidate = fs.mkdtempSync(path.join(locks, 'owner-'));
  const marker = process.pid + '-' + path.basename(candidate);
  const attempt = (): Unlock | null => {
    try {
      fs.renameSync(candidate, slot);
      return () => removeOwner(slot, marker);
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    }
    try {
      const [owner] = fs.readdirSync(slot);
      if (owner && !pidMayBeAlive(Number(owner.split('-')[0]))) removeOwner(slot, owner);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return null;
  };
  const discard = (error: unknown): never => {
    fs.rmSync(candidate, { recursive: true, force: true });
    throw error;
  };
  try {
    fs.writeFileSync(path.join(candidate, marker), JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { flag: 'wx' });
  } catch (error) {
    return discard(error);
  }
  return { attempt, discard, deadline: Date.now() + TIMEOUT_MS };
}

// Task updates are synchronous throughout the store. Hold this only around
// the disk read, merge and atomic write, never a CLI probe or an await.
export function lockFileSync(workstreamDir: string, name: string): Unlock {
  const lock = prepareFileLock(workstreamDir, name);
  try {
    for (let wait = 5; ; wait = Math.min(wait * 2, 50)) {
      const unlock = lock.attempt();
      if (unlock) return unlock;
      if (Date.now() >= lock.deadline) throw new Error(`Timed out waiting for ${name} lock. Try again.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  } catch (error) {
    return lock.discard(error);
  }
}

function removeOwner(slot: string, marker: string) {
  fs.unlinkSync(path.join(slot, marker));
  try {
    fs.rmdirSync(slot);
  } catch (err) {
    // Another rename may already have replaced the empty directory.
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
}

export function lockFile(workstreamDir: string, name: string, busyMessage: string): Unlock | Promise<Unlock> {
  const { attempt, discard, deadline } = prepareFileLock(workstreamDir, name);
  async function retry() {
    for (let wait = 10; Date.now() < deadline; wait = Math.min(wait * 2, 100)) {
      await delay(wait);
      const unlock = attempt();
      if (unlock) return unlock;
    }
    // 超时只放弃等待，不抢占仍在操作的进程。
    throw new Error(busyMessage);
  }
  try {
    return attempt() ?? retry().catch(discard);
  } catch (error) {
    return discard(error);
  }
}
