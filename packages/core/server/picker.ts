import fs from 'node:fs';
import path from 'node:path';
import { HOST, isDisallowedWorkspaceRoot, type OrchestratorHost } from './data-dir.js';
import { lockFile } from './file-lock.js';
import { jsonResult } from './mcp-result.js';
import { evaluatePickerLock } from './orchestrator.js';
import { readPickerBinding, WorkstreamStore, writePickerBinding } from './storage.js';
import type { PickerState, WorkerRunMeta, WorkstreamState } from './types.js';

export const SELECT_PROJECT_HINT = '未连接有效工作区，请先用 select_project 选择工作区根目录。';

/** A workspace can be a Git root, a multi-repo parent, or a zero-repo directory. */
function validWorkspaceRoot(input: string): string | null {
  if (!path.isAbsolute(input) || isDisallowedWorkspaceRoot(input)) return null;
  try {
    const root = fs.realpathSync.native(input);
    if (!fs.statSync(root).isDirectory() || isDisallowedWorkspaceRoot(root)) return null;
    const base = path.basename(root);
    if (base === '.workstream' || base === '.git') return null;
    return root;
  } catch {
    return null;
  }
}

export class ProjectPicker {
  constructor(private readonly dataDir: string) {}

  /** 多个连接器进程共用同一选择。派工或恢复发布 Worker 记录后才允许切换。 */
  async serialize<T>(run: () => Promise<T>) {
    const version = readPickerBinding(this.dataDir).bindingVersion;
    const unlock = await lockFile(this.dataDir, 'picker-binding', '项目操作正在进行，请稍后重试。');
    try {
      if (version !== readPickerBinding(this.dataDir).bindingVersion) {
        return { ...jsonResult('等待期间项目已切换，请刷新后重试。', { code: 'version_conflict' }), isError: true };
      }
      return await run();
    } finally {
      unlock();
    }
  }

  resolve(explicit: string): string;
  resolve(explicit?: string): string | null;
  resolve(explicit?: string): string | null {
    const { workspaceRoot } = readPickerBinding(this.dataDir);
    // 已保存的规范路径被替换为符号链接时，不跟随它跳到另一个项目。
    const current = workspaceRoot && validWorkspaceRoot(workspaceRoot) === workspaceRoot ? workspaceRoot : null;
    if (explicit !== undefined) {
      if (!current) throw new Error(SELECT_PROJECT_HINT);
      if (explicit !== current && validWorkspaceRoot(explicit) !== current) {
        throw new Error('workspaceRoot 与当前项目不符。请用 select_project 切换项目。');
      }
    }
    return current;
  }

  /** 仅首次打开可建立绑定，已有选择时换仓必须显式调用 select_project。 */
  resolveOpen(input: string) {
    if (!readPickerBinding(this.dataDir).workspaceRoot) {
      const result = this.change(input);
      if ('isError' in result) return result;
    }
    try {
      return this.resolve(input);
    } catch (error) {
      // 异仓请求始终拒绝。阶段锁生效时保留原有的阻塞来源和复核提示。
      const blocked = this.lockError();
      if (blocked) return blocked;
      throw error;
    }
  }

  snapshot(store?: WorkstreamStore, workers: WorkerRunMeta[] = []): PickerState {
    const { workspaceRoot, bindingVersion } = readPickerBinding(this.dataDir);
    if (store && store.workspaceRoot !== workspaceRoot) throw new Error('项目已切换，请刷新。');
    let state: WorkstreamState | undefined = store?.getState();
    let lockWorkers = workers;
    if (store) {
      const records = store.listWorkspaceWorkerRecords().map((record) => record.worker);
      lockWorkers = store.workstreamId === undefined && workers.length > 0 ? workers : records;
      if (!state?.orchestratorHost) {
        const hosts = store.listWorkspaceStreamStates()
          .map(({ state: streamState }) => streamState.orchestratorHost)
          .filter((host): host is OrchestratorHost => !!host);
        const inherited = hosts.includes(HOST) ? HOST : hosts[0] ?? null;
        if (state && inherited) state = { ...state, orchestratorHost: inherited };
      }
    }
    const { reason, ...lock } = evaluatePickerLock(HOST, !!store, state, lockWorkers);
    return { selectedWorkspaceRoot: workspaceRoot, bindingVersion, lockReason: reason, ...lock };
  }

  change(input: string | null, expectedVersion?: number) {
    const target = input === null ? null : validWorkspaceRoot(input);
    if (input !== null && !target) {
      return { ...jsonResult('请选择有效的工作区根目录，必须使用绝对路径。', { code: 'invalid_workspace' }), isError: true };
    }
    const binding = readPickerBinding(this.dataDir);
    if (expectedVersion !== undefined && expectedVersion !== binding.bindingVersion) {
      return { ...jsonResult('项目选择已更新，请刷新后重试。', {
        code: 'version_conflict', bindingVersion: binding.bindingVersion,
      }), isError: true };
    }
    if (target === binding.workspaceRoot) return jsonResult('项目选择未变。', binding);

    const blocked = this.lockError();
    if (blocked) return blocked;
    const next = writePickerBinding(this.dataDir, target, binding.bindingVersion + 1);
    return jsonResult(target ? '已选择项目。' : '已断开项目。', next);
  }

  private lockError() {
    const previous = this.resolve();
    if (!previous) return;
    const store = new WorkstreamStore({ workspaceRoot: previous, pluginDataDir: this.dataDir, createIfMissing: false });
    const pickerState = this.snapshot(store, store.listAllWorkers());
    if (pickerState.locked) {
      return { ...jsonResult(pickerState.lockReason!, { code: 'project_locked', pickerState }), isError: true };
    }
  }
}
