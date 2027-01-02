import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const bundled = new URL('../dist/server/data-dir.js', import.meta.url);
const dataDir = existsSync(bundled) ? bundled : new URL('../../core/dist/data-dir.js', import.meta.url);

// Hooks run directly under Node. Fail open if the plugin has not been built yet.
export const { DATA_DIR, HOST, HOST_DESCRIPTOR, pluginDataDir, PROFILES_FILE, isDisallowedWorkspaceRoot } = await import(dataDir.href).catch(() => {
  process.stdout.write('{}');
  process.exit(0);
});

function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Locate the active stream's state file inside a workspace's `.workstream` root.
 * Multi-stream workspaces keep state in `streams/<activeWorkstreamId>/state.json`
 * while legacy flat workspaces keep `state.json` at the root.
 */
export function locateWorkstream(dataRoot) {
  const root = path.resolve(dataRoot);
  const manifest = readJsonFile(path.join(root, 'workstreams.json'));
  if (manifest && typeof manifest === 'object' && Array.isArray(manifest.streams)) {
    const activeId = typeof manifest.activeWorkstreamId === 'string' ? manifest.activeWorkstreamId : '';
    const stream = manifest.streams.find((item) => item && item.id === activeId) ?? manifest.streams[0];
    if (stream && typeof stream.id === 'string' && stream.id) {
      const streamDir = path.join(root, 'streams', stream.id);
      return { workstreamDir: root, streamDir, stateFile: path.join(streamDir, 'state.json') };
    }
  }
  return { workstreamDir: root, streamDir: root, stateFile: path.join(root, 'state.json') };
}

/** Whether this conversation plans and delegates in the project of `state`. */
export const isOrchestrator = (state, conversationId) =>
  state?.active === true && state.orchestratorConversationId === conversationId &&
  (state.orchestratorHost ?? HOST) === HOST;
