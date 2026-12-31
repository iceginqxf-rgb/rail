import { lockFile, type Unlock } from '../file-lock.js';

// The uncontended path stays synchronous: a stop immediately after resume
// must see the new turn. Only a competing process makes dispatch yield.
export function lockWorkspaceWriteSlot(workstreamDir: string): Unlock | Promise<Unlock> {
  return lockFile(workstreamDir, 'workspace-write-slot', 'Workspace write slot is busy. Try again.');
}
