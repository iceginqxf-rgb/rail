/**
 * What the sidebar needs from Claude Code. `register.ts` is the only file that touches the mods
 * API; everything else goes through this interface, so node --test can drive it with a fake.
 */
export interface ToolResult {
  content?: ReadonlyArray<{ type: string; text?: string }>;
  isError?: boolean;
  structuredContent?: unknown;
}

export interface Host {
  /** Calls one of this plugin's own MCP tools, `app_*` ones included. */
  call(tool: string, args: Record<string, unknown>): Promise<ToolResult>;
  /**
   * Starts a turn in the main conversation once it is idle, so this can take minutes to settle.
   * Resolves to null when the turn started, or to the reason it was refused.
   */
  say(text: string, from: 'user' | 'sidebar'): Promise<string | null>;
  toast(text: string): void;
  redraw(): void;
  scrollToEnd(): void;
  readFile(path: string): Promise<string>;
  copy(text: string): Promise<boolean>;
}

export function resultText(res: ToolResult): string {
  return (res.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join(' ').trim();
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The structured part of a result. Claude Code may hand it over as the last text block instead of
 * `structuredContent`, so both forms are read.
 */
export function resultData<T>(res: ToolResult): T | null {
  if (isRecord(res.structuredContent)) return res.structuredContent as T;
  const last = (res.content ?? []).filter((c) => c.type === 'text').at(-1)?.text ?? '';
  if (!last.trimStart().startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(last);
    return isRecord(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}
