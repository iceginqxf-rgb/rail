#!/usr/bin/env node

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const STATUS = { PASS: 'PASS', WARN: 'WARN', FAIL: 'FAIL', INFO: 'INFO' };
const SECTIONS = { ENVIRONMENT: 'ENVIRONMENT', TOOLS: 'TOOLS' };
const rows = [];
const checks = {
  node: { command: null, exitCode: 0, ok: false },
  pnpm: { command: null, exitCode: null, ok: false },
  gh: { command: null, exitCode: null, ok: false, stdout: '', stderr: '' },
  clis: {},
};
const jsonMode = process.argv.includes('--json');
const extraPaths = process.argv.flatMap((arg, index) => {
  if (arg === '--path') return [process.argv[index + 1]];
  if (arg.startsWith('--path=')) return [arg.slice('--path='.length)];
  return [];
}).filter(Boolean);

function addRow(section, check, detail, status) {
  rows.push({ section, check, detail, status });
}

function pathDirectories() {
  const directories = [...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin'];
  for (const extra of extraPaths) {
    for (const directory of extra.split(path.delimiter)) {
      if (directory) directories.push(directory);
    }
  }
  return [...new Set(directories.filter(Boolean))];
}

function findBinary(name) {
  const candidates = [];
  if (process.env.PATH) {
    for (const directory of process.env.PATH.split(path.delimiter)) {
      candidates.push(path.join(directory, name));
    }
  }
  candidates.push(path.join(os.homedir(), '.local', 'bin', name), path.join('/opt/homebrew/bin', name));
  for (const extra of extraPaths) {
    for (const directory of extra.split(path.delimiter)) {
      candidates.push(path.join(directory, name));
    }
  }
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile() || stat.isSymbolicLink()) return candidate;
    } catch {
      // Continue searching.
    }
  }
  return null;
}

async function runVersion(command, args, timeout = 5000) {
  const result = { command, exitCode: null, stdout: '', stderr: '' };
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1' },
    });
    result.exitCode = 0;
    result.stdout = stdout.trim();
    result.stderr = stderr.trim();
  } catch (error) {
    result.exitCode = typeof error?.code === 'number' ? error.code : null;
    result.stdout = (error?.stdout || '').toString().trim();
    result.stderr = (error?.stderr || error?.message || '').toString().trim();
  }
  return result;
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function displayPath(candidate) {
  if (!candidate) return '';
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function statusFor(ok) {
  return ok ? STATUS.PASS : STATUS.WARN;
}

async function main() {
  const nodeResult = await runVersion(process.execPath, ['--version']);
  checks.node.command = `${process.execPath} --version`;
  checks.node.exitCode = nodeResult.exitCode;
  checks.node.ok = nodeResult.exitCode === 0 && /^v\d+\./.test(nodeResult.stdout);
  const nodeVersion = nodeResult.stdout || process.version;
  addRow(SECTIONS.ENVIRONMENT, 'Node.js', `${nodeVersion} (${process.execPath})`, statusFor(checks.node.ok));

  const pnpmPath = findBinary('pnpm');
  let pnpmResult = null;
  if (pnpmPath) {
    pnpmResult = await runVersion(pnpmPath, ['--version']);
    checks.pnpm.command = `${pnpmPath} --version`;
    checks.pnpm.exitCode = pnpmResult.exitCode;
    checks.pnpm.ok = pnpmResult.exitCode === 0 && Boolean(firstLine(pnpmResult.stdout));
  } else {
    checks.pnpm.command = 'pnpm --version';
    checks.pnpm.exitCode = null;
    checks.pnpm.ok = false;
  }
  addRow(
    SECTIONS.ENVIRONMENT,
    'pnpm',
    pnpmResult ? `${firstLine(pnpmResult.stdout)} (${displayPath(pnpmPath)})` : 'not found',
    statusFor(Boolean(checks.pnpm.ok)),
  );

  const ghPath = findBinary('gh');
  let ghResult = null;
  if (ghPath) {
    ghResult = await runVersion(ghPath, ['auth', 'status'], 8000);
    checks.gh.command = `${ghPath} auth status`;
    checks.gh.exitCode = ghResult.exitCode;
    checks.gh.stdout = '';
    checks.gh.stderr = ghResult.stderr;
    checks.gh.ok = ghResult.exitCode === 0;
  } else {
    checks.gh.command = 'gh auth status';
    checks.gh.exitCode = null;
    checks.gh.stdout = '';
    checks.gh.stderr = 'gh not found';
    checks.gh.ok = false;
  }
  const ghLoggedIn = checks.gh.ok ? 'yes' : 'no';
  addRow(
    SECTIONS.ENVIRONMENT,
    'gh auth status',
    ghPath ? `logged in: ${ghLoggedIn}; exit code: ${checks.gh.exitCode ?? 'n/a'}` : 'gh not found',
    checks.gh.ok ? STATUS.PASS : STATUS.WARN,
  );

  for (const cli of ['codex', 'droid', 'pi', 'claude']) {
    const foundPath = findBinary(cli);
    const found = Boolean(foundPath);
    checks.clis[cli] = {
      available: found,
      path: foundPath ? displayPath(foundPath) : null,
      searchedPaths: pathDirectories().filter((directory) => directory !== os.homedir()),
    };
    addRow(
      SECTIONS.TOOLS,
      cli,
      found ? `${displayPath(foundPath)}` : 'not found',
      found ? STATUS.PASS : STATUS.WARN,
    );
  }

  if (jsonMode) {
    const summary = {
      node: { version: nodeVersion, path: process.execPath, ok: checks.node.ok },
      pnpm: { version: pnpmResult ? firstLine(pnpmResult.stdout) : null, path: pnpmPath ? displayPath(pnpmPath) : null, ok: checks.pnpm.ok },
      gh: { available: Boolean(ghPath), path: ghPath ? displayPath(ghPath) : null, loggedIn: ghLoggedIn, exitCode: checks.gh.exitCode },
      clis: checks.clis,
    };
    console.log(JSON.stringify({ summary, checks }, null, 2));
    process.exitCode = 0;
    return;
  }

  console.log('harness-workstream doctor');
  console.log('Read-only environment check. No credentials or tokens are printed.');
  console.log('');
  let currentSection = '';
  for (const row of rows) {
    if (row.section !== currentSection) {
      currentSection = row.section;
      console.log(`[${currentSection}]`);
    }
    console.log(`  ${row.status.padEnd(4)} ${row.check}: ${row.detail}`);
  }
  console.log('');
  const missing = Object.entries(checks.clis).filter(([, value]) => !value.available).map(([name]) => name);
  if (missing.length > 0) {
    console.log(`Optional worker CLIs missing: ${missing.join(', ')}`);
  } else {
    console.log('All checked worker CLIs are available.');
  }
  console.log('Doctor completed; optional missing tools do not fail this check.');
}

main().catch((error) => {
  console.error(`doctor failed: ${error?.message || error}`);
  process.exitCode = 0;
});
