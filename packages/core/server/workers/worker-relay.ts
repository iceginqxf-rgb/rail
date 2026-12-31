import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { connect, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const host = fileURLToPath(new URL('./worker-host.js', import.meta.url));
const [workerId, address] = process.argv.slice(2);

function canUseProject(root: string) {
  try {
    process.chdir(root);
    const directory = fs.opendirSync(root);
    try { directory.readSync(); } finally { directory.closeSync(); }
    fs.rmdirSync(fs.mkdtempSync(root + '/.ws-check-'));
    return true;
  } catch {
    return false;
  }
}

function start(channel: Socket | number) {
  spawn(process.execPath, [host, workerId, ...(address ? ['--launchd'] : [])], {
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', channel],
  }).unref();
}

if (address) {
  const socket = connect(address);
  socket.on('error', () => socket.destroy());
  const input = createInterface({ input: socket });
  input.once('line', line => {
    input.close();
    if (canUseProject(JSON.parse(line))) start(socket);
    // Close only our descriptor. A shutdown would also disable the host's socket.
    socket.destroy();
  });
} else {
  start(3);
}
