import type { OrchestratorHost } from '../../core/server/host-types';

export interface McpAppBridgeOptions {
  hostId?: OrchestratorHost;
}

export interface UiToolResult {
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  text?: string;
}

export interface UiTheme {
  theme?: 'light' | 'dark';
  variables?: Record<string, string | undefined>;
  locale?: string;
}

type Subscribe<T> = (listener: (value: T) => void) => () => void;

/** One bridge per mounted web sidebar. Subscribe before connecting to receive the initial tool result. */
export interface UiHostBridge {
  readonly hostId: string;
  readonly workspaceMode: 'host-bound' | 'picker';
  /** The host delivers initial and changed snapshots through onToolResult. */
  readonly pushesSnapshots?: boolean;
  /** Embedded sidebars can read the host document language but only set their own subtree's language. */
  readonly hostOwnsDocumentLanguage?: boolean;
  connect(): Promise<void>;
  onToolInput: Subscribe<Record<string, unknown>>;
  onToolResult: Subscribe<UiToolResult>;

  /** Tool failures resolve with isError and text. Transport failures reject. */
  callTool(
    request: { name: string; arguments: Record<string, unknown> },
    options?: { timeout: number }
  ): Promise<UiToolResult>;
  /** False means the host refused delivery. A transport failure rejects. */
  sendToOrchestrator(text: string): Promise<boolean>;
  readonly canSendToOrchestrator: boolean;

  /** 打开成功时无返回值，降级时区分已复制和需要手动复制。 */
  openFile(path: string): Promise<void | 'copied' | 'manual'>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;

  readonly theme: {
    read(): UiTheme;
    subscribe: Subscribe<UiTheme>;
  };
}
