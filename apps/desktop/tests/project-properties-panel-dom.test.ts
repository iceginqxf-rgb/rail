// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { LocalProjectData, LocalTaskRow, RailWorkspace, WorkspaceWorkstream, WorkstreamUpdate } from '../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let ProjectPropertiesPanel: React.ComponentType<{
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
}>

beforeAll(async () => {
  // @ts-expect-error The TSX renderer component is loaded through Vitest; tsconfig.node.json has no jsx option.
  const module = await import('../src/renderer/src/components/ProjectPropertiesPanel')
  ProjectPropertiesPanel = module.ProjectPropertiesPanel
})

function makeTask(overrides: Partial<LocalTaskRow> & Pick<LocalTaskRow, 'id' | 'title'>): LocalTaskRow {
  const { id, title, ...rest } = overrides
  return {
    id,
    title,
    status: 'todo',
    priority: 'Medium',
    parentTaskId: null,
    fields: {},
    notes: '',
    stage: null,
    links: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...rest
  }
}

function projectData(tasks: LocalTaskRow[]): LocalProjectData {
  return {
    tasks,
    ledger: { progressEstimate: 0, current: '', history: [], updatedAt: '' },
    threads: [],
    profile: null
  }
}

function workspace(root: string, workstreamId: string, name: string): {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
} {
  const workstream = {
    id: workstreamId,
    name: `${name} stream`,
    active: true,
    updatedAt: '2026-01-02T00:00:00.000Z'
  } as WorkspaceWorkstream
  return {
    workspace: {
      root,
      name,
      icon: 'terminal',
      color: '',
      updatedAt: '2026-01-02T00:00:00.000Z',
      repos: [],
      githubRepos: [],
      workstreams: [workstream]
    } as unknown as RailWorkspace,
    workstream
  }
}

const mounted: Array<{ root: Root; container: HTMLElement }> = []

afterAll(() => {
  delete (window as unknown as { rail?: unknown }).rail
})

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    await act(async () => {
      entry.root.unmount()
    })
    entry.container.remove()
  }
})

describe('ProjectPropertiesPanel React DOM reconciliation', () => {
  it('keeps four cards and no stale workstream data across A -> B -> A switches', async () => {
    const alpha = makeTask({
      id: 'ALPHA-1',
      title: 'Alpha milestone',
      fields: { milestone: true }
    })
    const beta = makeTask({
      id: 'BETA-1',
      title: 'Beta milestone',
      fields: { milestone: true }
    })
    const data = new Map<string, LocalProjectData>([
      ['/ws-a\u0000ws_a', projectData([alpha])],
      ['/ws-b\u0000ws_b', projectData([beta])]
    ])
    const listeners = new Set<(event: WorkstreamUpdate) => void>()
    const workstreamApi = {
      getProjectBrief: vi.fn(async () => null),
      getLocalProject: vi.fn(async (root: string, workstreamId?: string) =>
        data.get(`${root}\u0000${workstreamId ?? ''}`) ?? projectData([])),
      callTool: vi.fn(async () => ({ isError: false, structuredContent: {} })),
      onUpdated: vi.fn((callback: (event: WorkstreamUpdate) => void) => {
        listeners.add(callback)
        return () => {
          listeners.delete(callback)
        }
      }),
      watchProject: vi.fn(async () => {})
    }
    ;(window as unknown as { rail: Record<string, unknown> }).rail = {
      platform: 'darwin',
      workstream: workstreamApi,
      getOsUsername: vi.fn(async () => 'tester'),
      openLocalDirectory: vi.fn(async () => true),
      openExternal: vi.fn(async () => true)
    }

    const a = workspace('/ws-a', 'ws_a', 'Alpha')
    const b = workspace('/ws-b', 'ws_b', 'Beta')
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mounted.push({ root, container })

    const renderPanel = async (next: { workspace: RailWorkspace; workstream: WorkspaceWorkstream }) => {
      await act(async () => {
        root.render(React.createElement(ProjectPropertiesPanel, {
          workspace: next.workspace,
          workstream: next.workstream
        }))
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }

    await renderPanel(a)
    expect(container.querySelectorAll('aside > section')).toHaveLength(4)
    expect(container.textContent).toContain('Alpha milestone')
    expect(container.textContent).not.toContain('Beta milestone')

    await renderPanel(b)
    expect(container.querySelectorAll('aside > section')).toHaveLength(4)
    expect(container.textContent).toContain('Beta milestone')
    expect(container.textContent).not.toContain('Alpha milestone')

    await renderPanel(a)
    expect(container.querySelectorAll('aside > section')).toHaveLength(4)
    expect(container.textContent).toContain('Alpha milestone')
    expect(container.textContent).not.toContain('Beta milestone')

    const cards = Array.from(container.querySelectorAll('aside > section'))
    expect(new Set(cards).size).toBe(4)
  })
})
