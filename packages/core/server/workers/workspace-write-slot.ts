import { lockFile, type Unlock } from '../file-lock.js';

// The uncontended path stays synchronous: a stop immediately after resume
// must see the new turn. Only a competing process makes dispatch yield.
export function lockWorkspaceWriteSlot(workstreamDir: string, key?: string): Unlock | Promise<Unlock> {
  const name = key ? `workspace-write-slot-${key}` : 'workspace-write-slot';
  return lockFile(workstreamDir, name, 'Workspace write slot is busy. Try again.');
}
