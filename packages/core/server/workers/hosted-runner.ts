import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { HOST as ORCHESTRATOR_HOST } from '../data-dir.js';
import type { WorkerRunMeta } from '../types.js';
import { createWorkerId, WorkerRunner, type ResumeWorkerOptions, type SpawnWorkerOptions } from './runner.js';
import type { HostReply, HostRequest } from './worker-host.js';
import { launchdChannel } from './launchd.js';
import { readHost } from './worker-owner.js';

interface Launch {
  channel?: Duplex;
  interrupted?: boolean;
}

const RELAY = fileURLToPath(new URL('./worker-relay.js', import.meta.url));

/**
 * The runner of a server that ends with its session, as in Claude Code. It hands every CLI to a
 * detached worker host, and reaches it afterwards through the files in the run directory.
 */
export class HostedWorkerRunner extends WorkerRunner {
  private readonly launching = new Map<string, Launch>();

  override isWorkerProcessRunning(workerId: string): boolean {
    return readHost(this.store.workerRunDir(workerId)) !== null;
  }

  override spawnWorker({ onStatusChange: _, ...options }: SpawnWorkerOptions): Promise<WorkerRunMeta> {
    return this.launch(createWorkerId(), { op: 'spawn', options });
  }

  override async resumeWorker(
    workerId: string,
    message: string,
    opts?: ResumeWorkerOptions | SpawnWorkerOptions['onStatusChange']
  ): Promise<WorkerRunMeta> {
    if (this.launching.has(workerId)) throw new Error(`Worker ${workerId} is already being resumed.`);
    const { onStatusChange: _, ...options } = typeof opts === 'function' ? {} as ResumeWorkerOptions : opts ?? {};
    return this.launch(workerId, { op: 'resume', message, options });
  }

  override interruptWorker(workerId: string): WorkerRunMeta {
    // A host that is still preparing the launch has not looked at the record for a stop yet.
    const launch = this.launching.get(workerId);
    if (launch) {
      launch.interrupted = true;
      launch.channel?.write('{"op":"interrupt"}\n');
    }
    return super.interruptWorker(workerId);
  }

  private async launch(workerId: string, request: HostRequest): Promise<WorkerRunMeta> {
    const root = this.store.workspaceRoot;
    const env = { ...process.env, WORKSTREAM_DATA_DIR: this.store.pluginDataDir, WORKSTREAM_HOST: ORCHESTRATOR_HOST };
    const launch: Launch = {};
    this.launching.set(workerId, launch);
    try {
      // Source runs (tsx) have no compiled relay. Keep their loader and preloads on the host.
      const source = import.meta.url.endsWith('.ts');
      const socket = source ? null : await launchdChannel(workerId, root);
      return await new Promise<WorkerRunMeta>((resolve, reject) => {
        if (socket) launch.channel = socket;
        else {
          const args = source
            ? [...process.execArgv, fileURLToPath(new URL('./worker-host.ts', import.meta.url)), workerId]
            : [RELAY, workerId];
          const child = spawn(process.execPath, args, {
            cwd: root, env: source ? env : {}, detached: source, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
          });
          if (source) child.unref();
          child.once('error', reject);
          launch.channel = child.stdio[3] as Duplex;
        }
        const channel = launch.channel;
        channel.once('error', reject);
        const replies = createInterface({ input: channel });
        replies.once('error', reject);
        replies.once('close', () => reject(new Error(`Worker ${workerId} could not be started (host disconnected).`)));
        replies.once('line', (line) => {
          try {
            const reply: HostReply = JSON.parse(line);
            if ('error' in reply) reject(new Error(reply.error));
            else resolve(reply.meta);
          } catch (err) {
            reject(err);
          }
        });
        channel.write(JSON.stringify({ root, request, env, workstreamId: this.store.workstreamId }) + '\n');
        if (launch.interrupted) channel.write('{"op":"interrupt"}\n');
      });
    } finally {
      this.launching.delete(workerId);
      launch.channel?.destroy();
    }
  }
}
