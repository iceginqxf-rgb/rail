import { describe, expect, it, vi } from 'vitest'
import type { WorkstreamApi, WorkstreamUpdate } from '../src/shared/types'
import { WorkstreamConnection } from '../src/shared/workstream-connection'

const root = 'project'
const snapshot = { structuredContent: { state: { workspaceRoot: root }, tasks: [], workers: [] } }

function setup() {
  const callTool = vi.fn<WorkstreamApi['callTool']>().mockResolvedValue(snapshot)
  const watchProject = vi.fn<WorkstreamApi['watchProject']>().mockResolvedValue(undefined)
  const listeners = new Set<(event: WorkstreamUpdate) => void>()
  const bridge = new WorkstreamConnection(root, {
    callTool, watchProject,
    onUpdated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  const push = () => listeners.forEach(listener => listener({
    workspaceRoot: root, scope: 'project', changedAt: new Date().toISOString()
  }))
  const receive = vi.fn()
  const off = bridge.onToolResult(receive)
  return { bridge, callTool, watchProject, listeners, receive, push, off }
}

describe('Electron IPC snapshot connection', () => {
  it.each([
    { response: { isError: true, text: 'Cannot load project' }, message: 'Cannot load project' },
    { response: { ...snapshot, isError: true, text: 'Rejected' }, message: 'Rejected' },
    { response: { structuredContent: { state: {} } }, message: 'Invalid Workstream snapshot' }
  ])('rejects the first unusable snapshot ($message), cleans up and allows retry', async ({ response, message }) => {
    const { bridge, callTool, watchProject, listeners, receive, push, off } = setup()
    try {
      callTool.mockResolvedValueOnce(response)
      await expect(bridge.connect()).rejects.toThrow(message)
      expect(receive).not.toHaveBeenCalled()
      expect(listeners.size).toBe(0)
      expect(watchProject.mock.calls).toEqual([[root], [null]])

      await bridge.connect()
      expect(callTool).toHaveBeenLastCalledWith(root, 'app_get_snapshot', {})
      expect(listeners.size).toBe(1)
      expect(receive).toHaveBeenCalledExactlyOnceWith(snapshot)
      push()
      await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(2))
    } finally {
      off()
    }
    expect(listeners.size).toBe(0)
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })

  it('keeps an early push from masking a failed initial snapshot', async () => {
    const { bridge, callTool, push, receive, off } = setup()
    try {
      callTool.mockImplementationOnce(async () => {
        push()
        return { isError: true, text: 'Unavailable' }
      })
      await Promise.all([
        expect(bridge.connect()).rejects.toThrow('Unavailable'),
        expect(bridge.connect()).rejects.toThrow('Unavailable')
      ])
      expect(receive).not.toHaveBeenCalled()
      expect(callTool).toHaveBeenCalledTimes(1)
    } finally {
      off()
    }
  })

  it('coalesces pushes during the initial snapshot into one follow-up read', async () => {
    const { bridge, callTool, push, receive, off } = setup()
    try {
      callTool.mockImplementationOnce(async () => {
        push()
        push()
        return snapshot
      })
      await bridge.connect()
      await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(2))
      expect(callTool).toHaveBeenCalledTimes(2)
    } finally {
      off()
    }
  })
})
