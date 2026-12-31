import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { getHostDescriptor, HOST_REGISTRY } from '../../core/server/host-types';
import type { McpAppBridgeOptions, UiHostBridge, UiTheme, UiToolResult } from './types';

function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe(listener: (value: T) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(value: T) {
      for (const listener of listeners) listener(value);
    },
  };
}

function toolResult(result: Awaited<ReturnType<App['callServerTool']>>): UiToolResult {
  return {
    structuredContent: result.structuredContent,
    isError: result.isError,
    text: result.content?.map(c => c.type === 'text' ? c.text : '').join(' '),
  };
}

function theme(ctx: ReturnType<App['getHostContext']>): UiTheme {
  return { theme: ctx?.theme, variables: ctx?.styles?.variables, locale: ctx?.locale };
}

export function createMcpAppBridge({ hostId }: McpAppBridgeOptions = {}): UiHostBridge {
  const host = getHostDescriptor(hostId);
  const copyText = async (text: string) => navigator.clipboard.writeText(text);
  const inputs = channel<Record<string, unknown>>();
  const results = channel<UiToolResult>();
  const changes = channel<UiTheme>();
  let connection: Promise<void> | undefined;
  let app: App;

  async function connect() {
    // Injected hosts never need to initialize the MCP App runtime.
    const { App } = await import('@modelcontextprotocol/ext-apps');
    app = new App({ name: 'Workstream', version: '0.2.0' }, {});
    app.ontoolinput = input => inputs.emit(input.arguments ?? {});
    app.ontoolresult = result => results.emit(toolResult(result));
    app.onhostcontextchanged = ctx => changes.emit(theme(ctx));
    await app.connect();
  }

  return {
    hostId: host.id,
    workspaceMode: host.workspaceMode,
    // React StrictMode may subscribe and connect twice to the same instance.
    connect: () => connection ??= connect(),
    onToolInput: inputs.subscribe,
    onToolResult: results.subscribe,
    theme: {
      read: () => theme(app?.getHostContext()),
      subscribe: changes.subscribe,
    },
    async callTool(request, options) {
      return toolResult(await app.callServerTool(request, options));
    },
    get canSendToOrchestrator() {
      return Boolean(app?.getHostCapabilities()?.message);
    },
    async sendToOrchestrator(text) {
      const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      return !result?.isError;
    },
    async openFile(path) {
      try {
        const request = host === HOST_REGISTRY.antigravity ? {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri: path.startsWith('file://') ? path : `file://${path}` },
        } : app.getHostCapabilities()?.experimental?.['openai/files'] ? {
          method: 'openai/files/open',
          params: { path: path.startsWith('file://') ? decodeURIComponent(new URL(path).pathname) : path },
        } : null;
        if (request) {
          const result = await app.request(
            request as unknown as Parameters<App['request']>[0],
            z.looseObject({ isError: z.boolean().optional() })
          );
          if (!result.isError) return;
        }
      } catch {
        // 宿主可能拒绝访问此路径，继续尝试复制。
      }
      try {
        await copyText(path);
        return 'copied';
      } catch {
        return 'manual';
      }
    },
    async openExternal(url) {
      try {
        await app.openLink({ url });
      } catch {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    copyText,
  };
}
