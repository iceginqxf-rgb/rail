import type { UiHostBridge, UiTheme, UiToolResult } from '@rail/ui/bridge/types'

function readTheme(): UiTheme {
  const root = document.documentElement
  return { theme: root.classList.contains('dark') ? 'dark' : 'light', locale: root.lang }
}

export class ElectronIpcBridge implements UiHostBridge {
  readonly hostId = 'rail-desktop'
  readonly workspaceMode = 'host-bound'
  readonly canSendToOrchestrator = false
  readonly pushesSnapshots = true
  private static watching?: ElectronIpcBridge
  private listeners = new Set<(result: UiToolResult) => void>()
  private unsubscribe?: () => void
  private revision = 0

  constructor(private readonly workspaceRoot: string) {}

  readonly theme = {
    read: readTheme,
    subscribe(listener: (theme: UiTheme) => void) {
      const observer = new MutationObserver(() => listener(readTheme()))
      observer.observe(document.documentElement, { attributeFilter: ['class', 'lang'] })
      return () => observer.disconnect()
    }
  }

  // The desktop never receives conversational tool inputs.
  onToolInput: UiHostBridge['onToolInput'] = () => () => {}

  onToolResult: UiHostBridge['onToolResult'] = (listener) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.dispose()
    }
  }

  async connect(): Promise<void> {
    if (this.unsubscribe) return
    ElectronIpcBridge.watching?.dispose()
    ElectronIpcBridge.watching = this
    const api = window.rail.workstream
    const unsubscribe = api.onUpdated(event => {
      if (event.scope !== 'project' || event.workspaceRoot !== this.workspaceRoot) return
      void this.refresh().catch(error => console.error(error))
    })
    this.unsubscribe = unsubscribe
    try {
      await api.watchProject(this.workspaceRoot)
      if (this.unsubscribe === unsubscribe) await this.refresh()
    } catch (error) {
      if (this.unsubscribe === unsubscribe) this.dispose()
      throw error
    }
  }

  private async refresh(): Promise<void> {
    const revision = ++this.revision
    const result = await this.callTool({ name: 'app_get_snapshot', arguments: {} })
    if (revision === this.revision) this.listeners.forEach(listener => listener(result))
  }

  dispose(): void {
    if (!this.unsubscribe) return
    this.revision++
    this.unsubscribe()
    this.unsubscribe = undefined
    ElectronIpcBridge.watching = undefined
    void window.rail.workstream.watchProject(null).catch(error => console.error(error))
  }

  callTool: UiHostBridge['callTool'] = ({ name, arguments: args }) =>
    window.rail.workstream.callTool(this.workspaceRoot, name, args)

  async sendToOrchestrator(): Promise<boolean> {
    return false
  }

  async openFile(path: string): Promise<void | 'copied' | 'manual'> {
    if (await window.rail.workstream.openLocalPath(this.workspaceRoot, path).catch(() => false)) return
    try {
      await this.copyText(path)
      return 'copied'
    } catch {
      return 'manual'
    }
  }

  openExternal(url: string): Promise<void> {
    return window.rail.openExternal(url)
  }

  copyText(text: string): Promise<void> {
    return navigator.clipboard.writeText(text)
  }
}
