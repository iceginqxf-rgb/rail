import type { WorkstreamSnapshot } from '../types';

/** What a sidebar shows before the first snapshot arrives. */
export function createFallbackSnapshot(): WorkstreamSnapshot {
  return {
    state: {
      active: false,
      title: 'Workstream',
      workspaceRoot: '',
      workstreamDir: '',
      taskSource: 'native',
      githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
    },
    workstreams: [],
    workspaceRepos: [],
    tasks: [],
    waitingTaskIds: [],
    ledger: {
      progressEstimate: 0,
      current: 'Connecting to Workstream MCP server...',
      history: [],
      updatedAt: new Date().toISOString(),
    },
    workers: [],
    handoffs: {},
    pendingQuestions: [],
    attentionItems: [],
    threads: [],
    sharedFiles: [],
    profiles: {
      defaultProfile: {
        provider: 'droid',
        model: 'custom:magpie/devin/swe-2-flash',
        reasoningEffort: 'high',
      },
      roleOverrides: {},
      autoNotifyOrchestrator: true,
      updatedAt: new Date().toISOString(),
    },
    detectedClis: [],
  };
}
