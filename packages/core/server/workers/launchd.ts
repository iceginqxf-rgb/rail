import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

const launchctl = '/bin/launchctl';
const relay = fileURLToPath(new URL('./worker-relay.js', import.meta.url));
const timeout = 3000;

function plist(label: string, args: string[]) {
  const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${args.map(arg => `<string>${xml(arg)}</string>`).join('')}</array>
<key>ProcessType</key><string>Interactive</string>
<key>AbandonProcessGroup</key><true/>
<key>RunAtLoad</key><true/>
<key>LaunchOnlyOnce</key><true/>
</dict></plist>`;
}

// Node does not expose Darwin's getsockopt(SOL_LOCAL, LOCAL_PEERPID).
async function peerPid(socket: Socket) {
  const child = spawn('/usr/bin/perl', ['-e', 'print unpack("i", getsockopt(STDIN, 0, 2))'], {
    env: {}, stdio: [socket, 'pipe', 'ignore'], timeout: 1000,
  });
  let output = '';
  child.stdout!.on('data', data => { output += data; });
  const [code] = await once(child, 'close');
  return code === 0 ? Number(output) : null;
}

function jobPid(job: string, dir: string) {
  let info: string;
  try {
    info = execFileSync(launchctl, ['print', job], {
      env: {}, encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const result = err as { status?: number; stderr?: string };
    if (result.status === 113 && result.stderr?.includes('Could not find service')) return null;
    throw err;
  }
  if (!info.includes(dir + '/job.plist')) throw new Error('Unknown launchd job');
  const pid = info.match(/^\s*pid = (\d+)$/m)?.[1];
  return pid ? Number(pid) : undefined;
}

export async function launchdChannel(workerId: string, root: string): Promise<Socket | null> {
  if (process.platform !== 'darwin' || !/^wrk_[\w-]+$/.test(workerId)) return null;
  const domain = `gui/${process.getuid!()}`;
  const label = `io.harness-workstream.worker.${workerId}.${randomUUID()}`;
  const job = domain + '/' + label;
  const listener = createServer();
  let dir: string | undefined;
  let pending: Socket | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    // Darwin limits Unix socket paths to 104 bytes, including the terminator.
    dir = fs.mkdtempSync('/tmp/ws-host-');
    const address = dir + '/s';
    const file = dir + '/job.plist';
    fs.writeFileSync(file, plist(label, [process.execPath, relay, workerId, address]));
    const connected = new Promise<Socket>((resolve, reject) => {
      listener.on('error', reject);
      listener.on('connection', socket => {
        if (pending) return socket.destroy();
        pending = socket;
        socket.on('error', () => socket.destroy());
        resolve(socket);
      });
    });
    const bootstrap = new Promise<void>((resolve, reject) => {
      listener.listen(address, () => {
        execFile(launchctl, ['bootstrap', domain, file], { env: {}, timeout }, err => err ? reject(err) : resolve());
      });
    });
    const prepare = async (directory: string) => {
      const [socket] = await Promise.all([connected, bootstrap]);
      const peer = await peerPid(socket);
      if (!peer || peer !== jobPid(job, directory)) throw new Error('Unexpected launch socket peer');
      socket.resume(); // Passing the socket to the PID check paused reads.
      socket.write(JSON.stringify(root) + '\n');
      const [ready] = await Promise.race([once(socket, 'data'), once(socket, 'close')]);
      if (ready?.toString() !== '1') throw new Error('Host did not start');
      // Dock can unload even an independent coalition's job until launchd removes it.
      while (!socket.destroyed && jobPid(job, directory) !== null) await delay(20);
      if (socket.destroyed) throw new Error('Host disconnected');
      return socket;
    };
    return await Promise.race([prepare(dir), new Promise<never>((_, reject) => {
      timer = setTimeout(reject, timeout);
    })]);
  } catch {
    pending?.destroy();
    // No worker request or environment has been sent. Cancel only this launch's preflight.
    try {
      if (dir && jobPid(job, dir)) {
        execFileSync(launchctl, ['kill', 'SIGKILL', job], { env: {}, timeout: 1000, stdio: 'ignore' });
        for (let i = 0; i < 20 && jobPid(job, dir); i++) await delay(20);
      }
    } catch { /* LaunchOnlyOnce also removes a job that has already exited. */ }
    return null;
  } finally {
    clearTimeout(timer);
    listener.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}
