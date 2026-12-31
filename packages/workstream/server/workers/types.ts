import type { CodexServiceTier, DetectedCliInfo, ReasoningEffort, WorkerProvider } from '../types.js';

export interface WorkerCommandSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd: string;
  stdinPrompt?: string;
}

export interface SkillRoute {
  name: string;
  description: string;
  path: string;
}

export interface WorkerStartParams {
  skillRoutes?: SkillRoute[];
  workerId: string;
  taskId: string;
  prompt: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  serviceTier?: CodexServiceTier;
  worktreePath: string;
  sharedDir: string;
  handoffSchemaPath: string;
  lastMessagePath: string;
  handoffOutputPath: string;
}

export interface ParsedCliEvent {
  sessionId?: string;
  activity?: string;
  textChunk?: string;
  isError?: boolean;
  errorMessage?: string;
  candidateHandoffJson?: string;
}

export interface WorkerCliAdapter {
  readonly provider: WorkerProvider;
  readonly label: string;
  readonly binary: string | null;
  readonly suggestedModels: string[];
  readonly supportsResume: boolean;
  readonly supportsOutputSchema: boolean;
  readonly notes?: string;
  detect(): DetectedCliInfo;
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec;
  buildResumeCommand(
    params: WorkerStartParams,
    sessionId: string,
    message: string
  ): WorkerCommandSpec;
  parseEventLine(line: string): ParsedCliEvent;
}
