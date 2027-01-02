import { WorkstreamConnection } from '../../../shared/workstream-connection'
import type { UiHostBridge, UiTheme } from '@rail/ui/bridge/types'

function readTheme(): UiTheme {
  const root = document.documentElement
  return { theme: root.classList.contains('dark') ? 'dark' : 'light', locale: root.lang }
}

export class ElectronIpcBridge extends WorkstreamConnection implements UiHostBridge {
  readonly hostId = 'rail-desktop'
  readonly workspaceMode = 'host-bound'
  readonly canSendToOrchestrator = false
  readonly pushesSnapshots = true
  readonly hostOwnsDocumentLanguage = true

  constructor(workspaceRoot: string, workstreamId?: string) {
    super(workspaceRoot, window.rail.workstream, workstreamId)
  }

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

  async sendToOrchestrator(): Promise<boolean> {
    return false
  }

  async openFile(path: string): Promise<void | 'copied' | 'manual'> {
    if (await window.rail.workstream.openLocalPath(this.workspaceRoot, path, this.workstreamId).catch(() => false)) return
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
