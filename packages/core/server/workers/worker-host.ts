import { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { WorkerRunMeta } from '../types.js';
import type { ResumeWorkerOptions, SpawnWorkerOptions } from './runner.js';

export type HostRequest =
  | { op: 'spawn'; options: Omit<SpawnWorkerOptions, 'onStatusChange'> }
  | { op: 'resume'; message: string; options?: Omit<ResumeWorkerOptions, 'onStatusChange'> }
  | { op: 'interrupt' };
export type HostReply = { meta: WorkerRunMeta } | { error: string };

const [workerId, source] = process.argv.slice(2);
const channel = new Socket({ fd: 3, readable: true, writable: true });
const requests = createInterface({ input: channel });
requests.on('error', () => channel.destroy());

async function run() {
  const lines = requests[Symbol.asyncIterator]();
  if (source === '--launchd') channel.write('1');
  const first = await lines.next();
  if (first.done) return;
  const { root, env, request, workstreamId } = JSON.parse(first.value) as {
    root: string; env: NodeJS.ProcessEnv; workstreamId?: string;
    request: Exclude<HostRequest, { op: 'interrupt' }>;
  };
  // The adapters read PATH, HOME and the orchestrator host at module initialization.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  const { WorkstreamStore } = await import('../storage.js');
  const { WorkerRunner } = await import('./runner.js');
  const { claimHost } = await import('./worker-owner.js');
  delete process.env.WORKSTREAM_HOST;
  const store = new WorkstreamStore({ workspaceRoot: root, workstreamId });
  const runner = new WorkerRunner(store, claimHost);
  const result = request.op === 'spawn'
    ? runner.spawnWorker({ ...request.options, workerId })
    : runner.resumeWorker(workerId, request.message, request.options);
  const reply = (message: HostReply) => {
    if (channel.writable) channel.end(JSON.stringify(message) + '\n');
  };
  void result.then(meta => reply({ meta }), err => reply({ error: err instanceof Error ? err.message : String(err) }));
  try {
    for await (const line of lines) {
      if (JSON.parse(line).op === 'interrupt') runner.interruptWorker(workerId);
    }
  } catch (err) {
    if (!channel.destroyed) throw err;
  }
}

await run();
