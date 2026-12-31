import fs from 'node:fs';
import path from 'node:path';
import { pidMayBeAlive } from './workers/worktree-cleanup.js';

const pause = new Int32Array(new SharedArrayBuffer(4));

/** Serialize state.json read-modify-write across both hosts, including the first write. */
export function withStateLock<T>(statePath: string, run: () => T): T {
  const lock = `${statePath}.lock`;
  const candidate = fs.mkdtempSync(`${lock}.`);
  const owner = `${process.pid}-${path.basename(candidate)}`;
  const deadline = Date.now() + 5000;
  try {
    // Publish a nonempty directory atomically. A rename cannot replace a nonempty lock.
    fs.writeFileSync(path.join(candidate, owner), '');
    for (;;) {
      try {
        fs.renameSync(candidate, lock);
        break;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      try {
        const [marker] = fs.readdirSync(lock);
        // Remove only the observed dead owner's unique marker. A second cleaner cannot
        // unlink a successor's marker, and the next rename can replace an empty directory.
        if (marker && !pidMayBeAlive(Number(marker.split('-')[0]))) {
          fs.unlinkSync(path.join(lock, marker));
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the workstream state lock');
      Atomics.wait(pause, 0, 0, 10);
    }
    try {
      return run();
    } finally {
      fs.renameSync(lock, candidate);
    }
  } finally {
    fs.rmSync(candidate, { recursive: true, force: true });
  }
}
