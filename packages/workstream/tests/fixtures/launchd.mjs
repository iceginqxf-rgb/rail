// Only the test server loads this module. Observe the plist before bootstrap without copying its contents.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const { HOME: home, TEST_LAUNCH: mode, TEST_SECRET: secret } = process.env;
const { execFile, execFileSync, spawn } = cp;
if (mode === 'other-os') Object.defineProperty(process, 'platform', { value: 'linux' });
cp.execFile = (file, args, ...rest) => {
  if (file !== '/bin/launchctl' || args[0] !== 'bootstrap') return execFile(file, args, ...rest);
  const plist = args[2];
  const dir = path.dirname(plist);
  const xml = fs.readFileSync(plist, 'utf8');
  const label = xml.match(/<key>Label<\/key><string>([^<]+)</)?.[1];
  fs.appendFileSync(home + '/jobs', JSON.stringify({
    label, dir, mode: fs.statSync(dir).mode & 0o777, exposed: xml.includes(secret) || xml.includes('EnvironmentVariables'),
    once: xml.includes('LaunchOnlyOnce') && !xml.includes('KeepAlive'),
  }) + '\n');
  if (mode === 'unavailable') return execFile(home + '/missing-launchctl', args, ...rest);
  if (mode === 'bootstrap') return execFile('/usr/bin/false', [], ...rest);
  const gate = home + '/gate.mjs';
  if (fs.existsSync(gate)) {
    fs.writeFileSync(plist, xml.replace('</string><string>', '</string><string>--import=' + gate + '</string><string>'));
  }
  if (mode === 'late-error') return execFile(file, args, rest[0], () => rest[1](new Error('Lost bootstrap result')));
  return execFile(file, args, ...rest);
};
cp.execFileSync = (file, args, ...rest) => {
  if (mode === 'print-error' && file === '/bin/launchctl' && args[0] === 'print' && fs.existsSync(home + '/detached')) {
    throw new Error('Cannot query job');
  }
  const info = execFileSync(file, args, ...rest);
  if (file === '/bin/launchctl' && args[0] === 'print') {
    const pid = Number(info.match(/^\s*pid = (\d+)$/m)?.[1]);
    if (pid) fs.writeFileSync(home + '/job-' + args[1].split('/').at(-1), JSON.stringify({
      pid, exposed: info.includes(secret), interactive: info.includes('spawn type = interactive'),
      abandon: info.includes('abandon process group'), relay: info.includes('/worker-relay.js'),
    }));
  }
  return info;
};
cp.spawn = (file, args, options) => {
  if (file === '/usr/bin/perl' && mode === 'wrong-peer') return spawn(file, ['-e', 'print 1'], options);
  if (args[0]?.endsWith('/worker-relay.js')) {
    fs.appendFileSync(home + '/relays', 'relay\n');
    if (fs.existsSync(home + '/gate.mjs')) options.env.NODE_OPTIONS = '--import=' + home + '/gate.mjs';
  }
  return spawn(file, args, options);
};
syncBuiltinESMExports();

if (mode === 'tree') {
  const dir = home + '/project';
  const timer = setInterval(() => {
    if (!fs.existsSync(dir + '/tree')) return;
    clearInterval(timer);
    const pids = [false, true].map(detached =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)', home], { detached, stdio: 'ignore' }).pid);
    fs.writeFileSync(dir + '/children', JSON.stringify(pids));
  }, 20).unref();
}
