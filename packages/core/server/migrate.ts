#!/usr/bin/env node
import path from 'node:path';
import { migrateWorkspaceToMultiStream, migrationCliUsage, type MigrationOptions } from './migration.js';

function parseArgs(argv: string[]): { workspaceRoot: string; options: MigrationOptions; help: boolean } {
  let dryRun = false;
  let streamName: string | undefined;
  let help = false;
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--stream-name') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--stream-name requires a value');
      streamName = value;
      index += 1;
    } else if (arg.startsWith('--stream-name=')) {
      streamName = arg.slice('--stream-name='.length);
      if (!streamName) throw new Error('--stream-name requires a value');
    } else if (arg === '--') {
      positional.push(...argv.slice(index + 1));
      break;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (help) {
    return { workspaceRoot: path.resolve(positional[0] ?? '.'), options: { dryRun }, help: true };
  }
  if (positional.length !== 1) throw new Error('Expected exactly one workspaceRoot.');
  return {
    workspaceRoot: path.resolve(positional[0]),
    options: { dryRun, ...(streamName && { streamName }) },
    help,
  };
}

function main(): void {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.help) {
      console.log(migrationCliUsage);
      return;
    }
    const result = migrateWorkspaceToMultiStream(parsed.workspaceRoot, parsed.options);
    if (result.dryRun) {
      console.log(JSON.stringify(result, null, 2));
      console.log('\nDry run only: no files were changed.');
      return;
    }
    if (result.alreadyMigrated) {
      console.log(`Already migrated: ${result.manifestPath}`);
      return;
    }
    console.log(`Migrated ${parsed.workspaceRoot}`);
    console.log(`  backup: ${result.backupDir ?? '(none)'}`);
    console.log(`  stream: ${result.streamId} -> ${result.streamDir}`);
    console.log(`  manifest: ${result.manifestPath}`);
    if (result.taskMapping.length) {
      console.log('  task ids: ' + result.taskMapping.map((entry) => `${entry.from} -> ${entry.to}`).join(', '));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(migrationCliUsage);
    process.exitCode = 1;
  }
}

main();
