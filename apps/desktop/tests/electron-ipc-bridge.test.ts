import { createFallbackSnapshot } from '@rail/ui/utils/fallback-snapshot'
import { describe, expect, it, vi } from 'vitest'
import type { WorkstreamApi, WorkstreamUpdate } from '../src/shared/types'
import { WorkstreamConnection } from '../src/shared/workstream-connection'

const root = 'project'
const data = createFallbackSnapshot()
data.state.workspaceRoot = root
const snapshot = { structuredContent: { ...data } }

function setup(workstreamId?: string) {
  const callTool = vi.fn<WorkstreamApi['callTool']>().mockResolvedValue(snapshot)
  const watchProject = vi.fn<WorkstreamApi['watchProject']>().mockResolvedValue(undefined)
  const listeners = new Set<(event: WorkstreamUpdate) => void>()
  const bridge = new WorkstreamConnection(root, {
    callTool, watchProject,
    onUpdated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }, workstreamId)
  const push = (overrideWorkstreamId: string | undefined = workstreamId) => listeners.forEach(listener => listener({
    workspaceRoot: root, workstreamId: overrideWorkstreamId, scope: 'project', changedAt: new Date().toISOString()
  }))
  const receive = vi.fn()
  const off = bridge.onToolResult(receive)
  return { bridge, callTool, watchProject, listeners, receive, push, off }
}

describe('Electron IPC snapshot connection', () => {
  it('subscribes to the selected workstream and ignores updates from another stream at the same root', async () => {
    const { bridge, callTool, watchProject, push, listeners, off } = setup('ws_a')
    try {
      await bridge.connect()
      expect(watchProject).toHaveBeenCalledWith(root, 'ws_a')
      push('ws_b')
      expect(callTool).toHaveBeenCalledTimes(1)
      listeners.forEach(listener => listener({ workspaceRoot: root, workstreamId: 'ws_a', scope: 'project', changedAt: '' }))
      await vi.waitFor(() => expect(callTool).toHaveBeenCalledTimes(2))
      expect(callTool).toHaveBeenLastCalledWith(root, 'app_get_snapshot', {}, 'ws_a')
    } finally { off() }
  })

  it('keeps the workstream identity on snapshot and mutation requests', async () => {
    const { bridge, callTool, off } = setup('ws_a')
    try {
      await bridge.connect()
      expect(callTool).toHaveBeenLastCalledWith(root, 'app_get_snapshot', {}, 'ws_a')
      await bridge.callTool({ name: 'app_merge_pr', arguments: { expectedHeadOid: 'a'.repeat(40) } })
      expect(callTool).toHaveBeenLastCalledWith(root, 'app_merge_pr', { expectedHeadOid: 'a'.repeat(40) }, 'ws_a')
    } finally {
      off()
    }
  })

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
      expect(callTool).toHaveBeenLastCalledWith(root, 'app_get_snapshot', {}, undefined)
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

  it.each([
    ['profiles', { profiles: undefined }],
    ['profiles.defaultProfile', { profiles: { ...data.profiles, defaultProfile: null } }],
    ['profiles.defaultProfile.model', { profiles: { ...data.profiles, defaultProfile: {} } }],
    ['profiles.roleOverrides', { profiles: { ...data.profiles, roleOverrides: undefined } }],
    ['profiles.roleOverrides.review', { profiles: { ...data.profiles, roleOverrides: { review: {} } } }],
    ['state.githubProject', { state: { ...data.state, githubProject: undefined } }],
    ['pendingQuestions', { pendingQuestions: undefined }],
    ['attentionItems', { attentionItems: null }],
    ['ledger.history', { ledger: { ...data.ledger, history: undefined } }],
    ['detectedClis', { detectedClis: {} }]
  ] as const)('rejects invalid %s before publishing and accepts a valid retry', async (_, invalid) => {
    const { bridge, callTool, watchProject, listeners, receive, off } = setup()
    try {
      callTool.mockResolvedValueOnce({ structuredContent: { ...data, ...invalid } })
      await expect(bridge.connect()).rejects.toThrow('Invalid Workstream snapshot')
      expect(receive).not.toHaveBeenCalled()
      expect(listeners.size).toBe(0)
      expect(watchProject).toHaveBeenLastCalledWith(null)
      await bridge.connect()
      expect(receive).toHaveBeenCalledExactlyOnceWith(snapshot)
    } finally {
      off()
    }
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
