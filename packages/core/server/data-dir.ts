import path from 'node:path';
import { getHostDescriptor } from './host-types.js';
export { isDisallowedWorkspaceRoot, isPluginCacheDir } from './workspace-guard.js';
export type { OrchestratorHost } from './host-types.js';

/** The folder in a project that holds its workstream. Every host works on the same one. */
export const DATA_DIR = '.workstream';

/** The entry point sets WORKSTREAM_HOST before loading the server or hooks. */
export const HOST_DESCRIPTOR = getHostDescriptor(process.env.WORKSTREAM_HOST);
export const { id: HOST, nativeProvider: NATIVE_PROVIDER, profilesFile: PROFILES_FILE } = HOST_DESCRIPTOR;

/** 显式数据目录由入口传入。直接运行时，选仓宿主也有自己的绑定空间。 */
export function pluginDataDir(): string {
  const configured = process.env.WORKSTREAM_DATA_DIR || process.env.PLUGIN_DATA;
  if (configured) return configured;
  const home = process.env.HOME || '/tmp';
  return HOST_DESCRIPTOR.workspaceMode === 'picker'
    ? path.join(home, '.config', 'harness-workstream', HOST)
    : path.join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream');
}
