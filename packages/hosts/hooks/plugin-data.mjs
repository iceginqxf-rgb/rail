import { existsSync } from 'node:fs';

const bundled = new URL('../dist/server/data-dir.js', import.meta.url);
const dataDir = existsSync(bundled) ? bundled : new URL('../../core/dist/data-dir.js', import.meta.url);

// Hooks run directly under Node. Fail open if the plugin has not been built yet.
export const { DATA_DIR, HOST, HOST_DESCRIPTOR, pluginDataDir, PROFILES_FILE, isDisallowedWorkspaceRoot } = await import(dataDir.href).catch(() => {
  process.stdout.write('{}');
  process.exit(0);
});

/** Whether this conversation plans and delegates in the project of `state`. */
export const isOrchestrator = (state, conversationId) =>
  state?.active === true && state.orchestratorConversationId === conversationId &&
  (state.orchestratorHost ?? HOST) === HOST;
