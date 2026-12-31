import { NATIVE_PROVIDER } from './data-dir.js';
import type { WorkerRunMeta } from './types.js';

export const KiB = 1024;
export const TOOL_FRAME_BYTES = 512 * KiB;
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function jsonResult(text: string, data: unknown) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: data as Record<string, unknown>,
  };
}

// The detached worker host must check the same result the MCP server will send.
export interface NativeDispatch {
  label: string;
  validator: boolean;
  requestIdBytes: number;
}

export function nativeDispatchResult(worker: WorkerRunMeta, { label, validator }: NativeDispatch) {
  if (!NATIVE_PROVIDER) return jsonResult('当前宿主不支持原生子代理，请使用外部 CLI。', { worker });
  const tool = { claude: 'Agent', antigravity: 'invoke_subagent' }[NATIVE_PROVIDER];
  const intro = validator ? '验证任务' : '原生子代理任务';
  return jsonResult(`${intro} ${worker.workerId}（${label}）已准备好。请将 nativeSubagentBrief 交给 ${tool} 工具。`, { worker });
}

export function assertNativeDispatchFits(worker: WorkerRunMeta, dispatch: NativeDispatch) {
  const result = nativeDispatchResult(worker, dispatch);
  const envelope = jsonBytes({ jsonrpc: '2.0', id: 0, result }) - jsonBytes(0);
  if (envelope + dispatch.requestIdBytes + 1 >= TOOL_FRAME_BYTES) {
    const hint = dispatch.validator
      ? 'Shorten the review target, task title or plan.md.'
      : 'Shorten the prompt or plan.md, or pass includePlan: false.';
    throw new Error(`Native brief exceeds the MCP response limit (512 KiB). No worker was started. ${hint}`);
  }
}
