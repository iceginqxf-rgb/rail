#!/usr/bin/env node
import path from 'node:path';
import {
  migrateMilestonesToLocal,
  milestoneMigrationCliUsage,
  type MilestoneMigrationOptions,
} from './milestone-migration.js';

function parseArgs(argv: string[]): {
  workspaceRoot: string;
  options: MilestoneMigrationOptions;
  help: boolean;
} {
  let dryRun = false;
  let streamId: string | undefined;
  let help = false;
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--stream') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--stream requires a value');
      streamId = value;
      index += 1;
    } else if (arg.startsWith('--stream=')) {
      streamId = arg.slice('--stream='.length);
      if (!streamId) throw new Error('--stream requires a value');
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
    options: { dryRun, ...(streamId && { streamId }) },
    help,
  };
}

function main(): void {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.help) {
      console.log(milestoneMigrationCliUsage);
      return;
    }
    const result = migrateMilestonesToLocal(parsed.workspaceRoot, parsed.options);
    if (result.dryRun) {
      console.log(JSON.stringify(result, null, 2));
      console.log('\nDry run only: no files were changed.');
      return;
    }
    if (result.alreadyMigrated) {
      console.log('Already migrated: no legacy TASK-N parent milestones to convert.');
      return;
    }
    console.log(`Migrated milestones in ${parsed.workspaceRoot}`);
    console.log(`  stream: ${result.streamId} -> ${result.streamDir}`);
    console.log(`  backup: ${result.backupDir ?? '(none)'}`);
    console.log(`  renumber backup: ${result.renumberBackupDir ?? '(none)'}`);
    console.log(
      '  task ids: ' + result.taskMapping.map((entry) => `${entry.from} -> ${entry.to}`).join(', ')
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(milestoneMigrationCliUsage);
    process.exitCode = 1;
  }
}

main();
