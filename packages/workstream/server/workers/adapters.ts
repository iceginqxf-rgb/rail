import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { NATIVE_PROVIDER } from '../data-dir.js';
import { ReasoningEffortSchema } from '../schemas.js';
import type { DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProvider } from '../types.js';
import { renderSkillRoutes } from './skill-routing.js';
import type { ParsedCliEvent, WorkerCliAdapter, WorkerCommandSpec, WorkerStartParams } from './types.js';

const HOME = os.homedir();

const SEARCH_DIRS = [
  path.join(HOME, '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(HOME, '.amp', 'bin'),
  path.join(HOME, '.npm-global', 'bin'),
  // Version-manager & package-manager bins
  path.dirname(process.execPath),
  path.join(HOME, '.volta', 'bin'),
  path.join(HOME, '.bun', 'bin'),
  path.join(HOME, 'Library', 'pnpm'),
  path.join(HOME, '.pnpm-global', 'bin'),
  path.join(HOME, '.cargo', 'bin'),
  path.join(HOME, '.factory', 'bin'),
  path.join(HOME, '.claude', 'local'),
  ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
];

// Allowlisted one-click install specs keyed strictly by provider.
const CLI_INSTALL_SPECS: Partial<
  Record<
    WorkerProvider,
    { command: string | null; docsUrl: string | null; postInstallHint: string | null }
  >
> = {
  codex: {
    command: 'npm install -g @openai/codex',
    docsUrl: 'https://github.com/openai/codex',
    postInstallHint: 'Installed. Run `codex` once in terminal if sign-in is needed.',
  },
  droid: {
    command: 'curl -fsSL https://app.factory.ai/cli | sh',
    docsUrl: 'https://docs.factory.ai/cli/getting-started/overview',
    postInstallHint: 'Installed. Run `droid` once in terminal to sign in.',
  },
  pi: {
    command: 'npm install -g @mariozechner/pi-coding-agent',
    docsUrl: 'https://github.com/badlogic/pi-mono',
    postInstallHint: 'Installed. Run `pi` once in terminal to configure provider auth.',
  },
  claude: {
    command: 'npm install -g @anthropic-ai/claude-code',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code',
    postInstallHint: 'Installed. Run `claude` once in terminal to sign in.',
  },
  antigravity: { command: null, docsUrl: null, postInstallHint: null },
};

// Per-provider install state so repeated UI polls keep "Installing..." visible.
// Exported for tests that verify live install-state overlay on cached scans.
export const installStates = new Map<WorkerProvider, { state: 'installing' | 'installed' | 'error'; message?: string | null }>();
const activeInstallChildren = new Map<WorkerProvider, ChildProcess>();

// 60s TTL version cache keyed by absolute binary path.
const VERSION_CACHE_TTL_MS = 60_000;
const versionCache = new Map<string, { version: string | null; expiresAt: number }>();

const VERSION_TIMEOUT_MS = 1_500;
const INSTALL_TIMEOUT_MS = 180_000;

export function parseCliVersionOutput(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  // Prefer the first explicit semver token in the output.
  const m = raw.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  if (m) return m[1];
  const m2 = raw.match(/(\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  return m2 ? m2[1] : null;
}

function readCliVersion(binPath: string, refreshCache: boolean): string | null {
  const cached = versionCache.get(binPath);
  const now = Date.now();
  if (!refreshCache && cached && cached.expiresAt > now) {
    return cached.version;
  }
  let version: string | null = null;
  try {
    const res = spawnSync(binPath, ['--version'], {
      timeout: VERSION_TIMEOUT_MS,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    version = parseCliVersionOutput(out);
  } catch {
    version = null;
  }
  versionCache.set(binPath, { version, expiresAt: now + VERSION_CACHE_TTL_MS });
  return version;
}

function invalidateVersionCache(): void {
  versionCache.clear();
}

function truncateMessage(msg: string, max = 160): string {
  const oneLine = msg.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1)}…`;
}

export function resolveBinary(name: string | null): string | null {
  if (!name) return null;
  const seen = new Set<string>();
  for (const dir of SEARCH_DIRS) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const st = fs.statSync(candidate);
      if (st.isFile() || st.isSymbolicLink()) return candidate;
    } catch {
      // Not here
    }
  }
  return null;
}

export interface ModelOptionEntry {
  id: string;
  label: string;
  supportedReasoningEfforts?: string[];
  defaultReasoningEffort?: string;
}

function readDroidCustomModels(): ModelOptionEntry[] {
  try {
    const settingsPath = path.join(os.homedir(), '.factory', 'settings.json');
    if (!fs.existsSync(settingsPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      customModels?: Array<{ id?: unknown; displayName?: unknown }>;
    };
    if (!Array.isArray(parsed.customModels)) return [];
    const out: ModelOptionEntry[] = [];
    const seen = new Set<string>();
    for (const entry of parsed.customModels) {
      if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) continue;
      const id = entry.id.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      const label =
        typeof entry.displayName === 'string' && entry.displayName.trim()
          ? entry.displayName.trim()
          : id;
      out.push({ id, label });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// droid exec --help parsing: built-in models with per-model reasoning efforts
// ---------------------------------------------------------------------------

export interface DroidHelpModelEntry {
  id: string;
  label: string;
  efforts?: string[];
  defaultEffort?: string;
}

export function parseDroidExecHelpModels(helpText: string): DroidHelpModelEntry[] {
  if (!helpText || typeof helpText !== 'string') return [];
  const lines = helpText.split('\n');

  // 1) "Model details:" lines bind the display label to effort metadata:
  //    "  - Opus 5.5: supports reasoning: Yes; supported: [low, medium]; default: medium"
  //    "  - Auto Model: supports reasoning: No; supported: [none]; default: none"
  const detailsByLabel = new Map<string, { efforts: string[]; defaultEffort?: string }>();
  for (const line of lines) {
    const m = line.match(/^\s+-\s+(.+?):\s+supports reasoning:\s+(Yes|No);\s+supported:\s+\[([^\]]*)\](?:;\s+default:\s+([A-Za-z]+))?/);
    if (!m) continue;
    const label = m[1].replace(/\s*\[Deprecated\]\s*$/, '').trim();
    const efforts = m[3]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    detailsByLabel.set(label, {
      efforts,
      defaultEffort: m[4] ? m[4].trim() : undefined,
    });
    // The "Available Models" row for the current default model carries a
    // "(default)" suffix the detail lines do not, so index both spellings.
    if (!detailsByLabel.has(`${label} (default)`)) {
      detailsByLabel.set(`${label} (default)`, detailsByLabel.get(label)!);
    }
  }

  // 2) "Available Models:" rows: padded model id followed by the display label.
  //    Custom-model rows (custom:*) are excluded here because their labels do not
  //    match the detail lines and settings.json covers them separately.
  const out: DroidHelpModelEntry[] = [];
  const seen = new Set<string>();
  let inAvailable = false;
  for (const line of lines) {
    if (/^Available Models:\s*$/.test(line)) {
      inAvailable = true;
      continue;
    }
    if (!inAvailable) continue;
    // Any unindented line (section headers like "Custom Models:" or "Model
    // details:") ends the Available Models block.
    if (/^\S/.test(line)) break;
    if (line.trim() === '') continue;
    const m = line.match(/^\s{2}(\S+)\s{2,}(.+?)\s*$/);
    if (!m) continue;
    const id = m[1];
    if (id.startsWith('custom:')) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const label = m[2].replace(/\s*\[Deprecated\]\s*$/, '').trim();
    const details = detailsByLabel.get(label);
    out.push({
      id,
      label,
      ...(details && details.efforts.length > 0 ? { efforts: details.efforts } : {}),
      ...(details?.defaultEffort ? { defaultEffort: details.defaultEffort } : {}),
    });
  }
  return out;
}

// 60s TTL cache for the droid exec --help probe.
const DROID_HELP_CACHE_TTL_MS = 60_000;
let droidHelpCache: { entries: DroidHelpModelEntry[]; expiresAt: number } | null = null;

function readDroidBuiltinModels(binPath: string | null, refreshCache = false): DroidHelpModelEntry[] {
  const now = Date.now();
  if (!refreshCache && droidHelpCache && droidHelpCache.expiresAt > now) {
    return droidHelpCache.entries;
  }
  let entries: DroidHelpModelEntry[] = [];
  try {
    const cmd = binPath && binPath !== 'builtin' ? binPath : resolveBinary('droid');
    if (cmd) {
      const res = spawnSync(cmd, ['exec', '--help'], {
        timeout: 5_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const out = `${res.stdout || ''}\n${res.stderr || ''}`;
      entries = parseDroidExecHelpModels(out);
    }
  } catch {
    entries = [];
  }
  droidHelpCache = { entries, expiresAt: now + DROID_HELP_CACHE_TTL_MS };
  return entries;
}

// ---------------------------------------------------------------------------
// codex ~/.codex/models_cache.json + config.toml parsing
// ---------------------------------------------------------------------------

export interface CodexModelsCacheEntry {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort?: string;
}

export function parseCodexModelsCacheJson(raw: string, hidden?: Set<string>): CodexModelsCacheEntry[] {
  try {
    const parsed = JSON.parse(raw) as { models?: unknown };
    if (!parsed || !Array.isArray(parsed.models)) return [];
    const out: CodexModelsCacheEntry[] = [];
    const seen = new Set<string>();
    for (const entry of parsed.models as Array<Record<string, unknown>>) {
      if (!entry || typeof entry !== 'object') continue;
      const slug = typeof entry.slug === 'string' ? entry.slug.trim() : '';
      if (entry.visibility !== 'list') {
        if (slug && entry.visibility) hidden?.add(slug);
        continue;
      }
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const label =
        typeof entry.display_name === 'string' && entry.display_name.trim()
          ? entry.display_name.trim()
          : slug;
      const efforts: string[] = [];
      if (Array.isArray(entry.supported_reasoning_levels)) {
        for (const lvl of entry.supported_reasoning_levels as Array<Record<string, unknown>>) {
          if (lvl && typeof lvl.effort === 'string' && lvl.effort.trim()) {
            efforts.push(lvl.effort.trim());
          }
        }
      }
      const defaultEffort =
        typeof entry.default_reasoning_level === 'string' && entry.default_reasoning_level.trim()
          ? entry.default_reasoning_level.trim()
          : undefined;
      out.push({ id: slug, label, efforts, defaultEffort });
    }
    return out;
  } catch {
    return [];
  }
}

export interface CodexTomlDefaults {
  model?: string;
  reasoningEffort?: string;
}

export function parseCodexConfigToml(raw: string): CodexTomlDefaults {
  try {
    // A line resembling a model assignment can be part of a multiline instruction.
    const { model, model_reasoning_effort } = parseToml(raw);
    const defaults: CodexTomlDefaults = {};
    if (typeof model === 'string' && !/[\r\n]/.test(model)) defaults.model = model.trim();
    if (typeof model_reasoning_effort === 'string') defaults.reasoningEffort = model_reasoning_effort.trim();
    return defaults;
  } catch {
    // Parse errors can contain excerpts of the user's configuration.
    return {};
  }
}

function readCodexModelOptions(suggestions: string[]): ModelOptionEntry[] | undefined {
  const dir = path.join(os.homedir(), '.codex');
  const hidden = new Set<string>();
  try {
    const entries = parseCodexModelsCacheJson(fs.readFileSync(path.join(dir, 'models_cache.json'), 'utf8'), hidden);
    if (entries.length) {
      return entries.map((e) => ({
        id: e.id,
        label: e.label,
        ...(e.efforts.length > 0 ? { supportedReasoningEfforts: e.efforts } : {}),
        ...(e.defaultEffort ? { defaultReasoningEffort: e.defaultEffort } : {}),
      }));
    }
  } catch {
    // Missing or unreadable cache. Try the CLI defaults independently.
  }

  const fallback = suggestions.filter((id) => !hidden.has(id));
  try {
    const { model, reasoningEffort } = parseCodexConfigToml(fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'));
    if (model && !hidden.has(model)) {
      const effort = ReasoningEffortSchema.safeParse(reasoningEffort);
      return [
        {
          id: model,
          label: model,
          ...(effort.success && effort.data !== 'off' ? { defaultReasoningEffort: effort.data } : {}),
        },
        ...fallback.filter((id) => id !== model).map((id) => ({ id, label: id })),
      ];
    }
  } catch {
    // Never include local config or read errors in the detection result.
  }
  return fallback.length === suggestions.length ? undefined : fallback.map((id) => ({ id, label: id }));
}

// ---------------------------------------------------------------------------
// CLI login-state probes. These NEVER read or surface credential material:
// they only inspect file existence, environment-variable presence, and the
// exit codes / redacted status lines of first-party `login status` commands.
// ---------------------------------------------------------------------------

export interface CliAuthProbe {
  authStatus: 'authenticated' | 'unauthenticated' | 'unknown';
  authDetail: string | null;
  loginCommand: string | null;
}

function runStatusCommand(cmd: string, args: string[], timeoutMs = 4_000): { code: number | null; out: string } | null {
  try {
    const res = spawnSync(cmd, args, {
      timeout: timeoutMs,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.error) return null;
    return {
      code: res.status,
      out: `${res.stdout || ''}\n${res.stderr || ''}`,
    };
  } catch {
    return null;
  }
}

function probeCodexAuth(binPath: string | null): CliAuthProbe {
  const loginCommand = 'codex login';
  if (!binPath || binPath === 'builtin') {
    return { authStatus: 'unknown', authDetail: null, loginCommand };
  }
  const res = runStatusCommand(binPath, ['login', 'status']);
  if (!res) return { authStatus: 'unknown', authDetail: null, loginCommand };
  const out = res.out.toLowerCase();
  if (res.code === 0 && /logged in|authenticated/.test(out)) {
    return {
      authStatus: 'authenticated',
      authDetail: truncateMessage(res.out.split('\n').find((l) => l.trim()) || 'Logged in', 120),
      loginCommand,
    };
  }
  if (/not logged in|unauthenticated|no auth|login required/.test(out) || res.code !== 0) {
    return { authStatus: 'unauthenticated', authDetail: null, loginCommand };
  }
  return { authStatus: 'unknown', authDetail: null, loginCommand };
}

function probeDroidAuth(): CliAuthProbe {
  const loginCommand = 'droid';
  // Presence of the keychain entry or an env key proves a credential is
  // configured; contents are never read.
  if (process.env.FACTORY_API_KEY && process.env.FACTORY_API_KEY.trim()) {
    return { authStatus: 'authenticated', authDetail: 'FACTORY_API_KEY is set', loginCommand };
  }
  try {
    const dir = path.join(os.homedir(), '.factory');
    const entries = fs.readdirSync(dir);
    if (entries.some((e) => /^auth.*\.loginkeychain$/.test(e))) {
      return { authStatus: 'authenticated', authDetail: 'Signed in (keychain entry present)', loginCommand };
    }
  } catch {
    return { authStatus: 'unknown', authDetail: null, loginCommand };
  }
  return { authStatus: 'unauthenticated', authDetail: null, loginCommand };
}

function probeClaudeAuth(binPath: string | null): CliAuthProbe {
  const loginCommand = 'claude auth login';
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim()) {
    return { authStatus: 'authenticated', authDetail: 'ANTHROPIC_API_KEY is set', loginCommand };
  }
  if (!binPath || binPath === 'builtin') {
    return { authStatus: 'unknown', authDetail: null, loginCommand };
  }
  const res = runStatusCommand(binPath, ['auth', 'status']);
  if (!res) return { authStatus: 'unknown', authDetail: null, loginCommand };
  const out = res.out.toLowerCase();
  if (res.code === 0 && /logged in|authenticated|active/.test(out)) {
    return { authStatus: 'authenticated', authDetail: null, loginCommand };
  }
  if (/not logged in|unauthenticated|no credentials|login required/.test(out)) {
    return { authStatus: 'unauthenticated', authDetail: null, loginCommand };
  }
  return { authStatus: 'unknown', authDetail: null, loginCommand };
}

const PI_PROVIDER_KEY_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'ZAI_API_KEY',
];

function probePiAuth(): CliAuthProbe {
  const loginCommand = 'pi';
  try {
    const authPath = path.join(os.homedir(), '.pi', 'agent', 'auth.json');
    if (fs.existsSync(authPath)) {
      // Only the key shape is inspected, never credential values.
      const parsed = JSON.parse(fs.readFileSync(authPath, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
        return { authStatus: 'authenticated', authDetail: 'Provider credentials configured', loginCommand };
      }
    }
  } catch {
    // fall through to env probing
  }
  if (PI_PROVIDER_KEY_ENV_VARS.some((name) => Boolean(process.env[name] && process.env[name]?.trim()))) {
    return { authStatus: 'authenticated', authDetail: 'Provider API key environment variable is set', loginCommand };
  }
  return { authStatus: 'unauthenticated', authDetail: null, loginCommand };
}

const authProbes: Record<WorkerProvider, (binPath: string | null) => CliAuthProbe> = {
  codex: probeCodexAuth,
  droid: probeDroidAuth,
  claude: probeClaudeAuth,
  pi: probePiAuth,
  // agy 无法在不发起登录的情况下查询登录状态。
  antigravity: binPath => ({ authStatus: 'unknown', authDetail: null, loginCommand: binPath ? 'agy' : null }),
};

function makeDetect(
  adapter: WorkerCliAdapter,
  modelOptions?: ModelOptionEntry[]
): DetectedCliInfo {
  const native = adapter.binary === null;
  const foundPath = native ? 'builtin' : resolveBinary(adapter.binary);
  const suggestedModels = modelOptions?.map((m) => m.id) ?? adapter.suggestedModels;
  const spec = CLI_INSTALL_SPECS[adapter.provider];
  const installState = installStates.get(adapter.provider);
  const version =
    !native && foundPath
      ? readCliVersion(foundPath, false)
      : null;
  const auth =
    native
      ? { authStatus: 'unknown' as const, authDetail: null, loginCommand: null }
      : authProbes[adapter.provider](foundPath);
  return {
    provider: adapter.provider,
    label: adapter.label,
    binary: adapter.binary,
    available: Boolean(foundPath),
    ...(native && { native }),
    path: foundPath,
    version,
    installCommand: spec?.command ?? null,
    docsUrl: spec?.docsUrl ?? null,
    installState: installState?.state ?? 'idle',
    installMessage: installState?.message ?? null,
    suggestedModels,
    ...(modelOptions && modelOptions.length > 0 ? { modelOptions } : {}),
    supportsResume: adapter.supportsResume,
    supportsOutputSchema: adapter.supportsOutputSchema,
    notes: adapter.notes,
    authStatus: auth.authStatus,
    authDetail: auth.authDetail,
    loginCommand: auth.loginCommand,
  };
}

function safeJsonParse(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export const HANDOFF_EXAMPLE = JSON.stringify({
  successState: 'success',
  returnToOrchestrator: true,
  commitId: null,
  validatorsPassed: null,
  handoff: {
    whatWasImplemented: '<at least 50 characters describing concrete work done>',
    whatWasLeftUndone: '',
    verification: {
      commandsRun: [{ command: '...', exitCode: 0, observation: '...' }],
      interactiveChecks: null,
    },
    discoveredIssues: [{ severity: 'non_blocking', description: '...', suggestedFix: null }],
    salientSummary: '<1-4 concise sentences>',
  },
}, null, 2);

export function buildWorkerBrief(params: {
  skillRoutes?: WorkerStartParams['skillRoutes'];
  workerId: string;
  taskId: string;
  prompt: string;
  sharedDir: string;
  handoffOutputPath: string;
  /**
   * When true (codex --output-schema), the final response itself must be the
   * raw Handoff JSON object. When false/omitted, the worker writes the JSON
   * to `handoffOutputPath` and returns a concise human-readable Markdown
   * summary instead of pasting the raw envelope.
   */
  finalResponseAsJson?: boolean;
}): string {
  const finalRule = params.finalResponseAsJson
    ? `4. Return the exact JSON object described above as your final response (it must match --output-schema).`
    : [
        `4. Write that exact JSON object directly to: ${params.handoffOutputPath} (for machine/Orchestrator parsing).`,
        '   For your final response, output a concise, human-readable Markdown delivery summary using bullet points:',
        '   - 1-sentence outcome',
        '   - key changes / commit / PR link',
        '   - verification results',
        '   - any caveats or deliverables',
        '   Do NOT paste the raw Handoff JSON object in your final response.',
      ].join('\n');

  return [
    `# Workstream Task Assignment (${params.taskId})`,
    `Worker ID: ${params.workerId}`,
    `Shared Folder: ${params.sharedDir}`,
    '',
    '## Task Brief',
    params.prompt,
    '',
    ...renderSkillRoutes(params.skillRoutes),
    '## Mandatory Rules',
    '1. Stay focused strictly on this deliverable. Save cross-agent findings or artifacts in the Shared Folder above.',
    '2. Run concrete checks/tests covering your change and capture exact command outputs and exit codes.',
    '3. Language mirroring: write your final delivery summary, PR title/description, and every human-readable Handoff JSON field (whatWasImplemented, whatWasLeftUndone, salientSummary, observation, description, suggestedFix) in the SAME language as the Task Brief above; keep code identifiers, file paths, branch names, JSON keys, and shell commands unchanged.',
    '4. Report success, partial or failure in successState. Replace all placeholders in this Handoff JSON example:',
    HANDOFF_EXAMPLE,
    finalRule,
  ].join('\n');
}

function codexConfigArgs({ reasoningEffort, serviceTier }: WorkerStartParams): string[] {
  const args = ['-c', `model_reasoning_effort=${reasoningEffort}`];
  if (serviceTier) args.push('-c', `service_tier="${serviceTier}"`);
  return args;
}

const codexAdapter: WorkerCliAdapter = {
  provider: 'codex',
  label: 'Codex CLI',
  binary: 'codex',
  suggestedModels: ['gpt-5-codex', 'gpt-5', 'o3', 'o4-mini'],
  supportsResume: true,
  supportsOutputSchema: true,
  notes: 'Uses codex exec --json with --output-schema for strict structured handoffs.',
  detect() {
    return makeDetect(this, readCodexModelOptions(this.suggestedModels));
  },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('codex') || 'codex';
    const brief = buildWorkerBrief({ ...params, finalResponseAsJson: true });
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '--json',
        '--dangerously-bypass-approvals-and-sandbox',
        '-m',
        params.model,
        ...codexConfigArgs(params),
        '--output-schema',
        params.handoffSchemaPath,
        '-o',
        params.lastMessagePath,
        '-C',
        params.worktreePath,
        '-s',
        'workspace-write',
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('codex') || 'codex';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        'resume',
        sessionId,
        '--json',
        '--dangerously-bypass-approvals-and-sandbox',
        '-m',
        params.model,
        ...codexConfigArgs(params),
        '-o',
        params.lastMessagePath,
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 180) || undefined };
    const sessionId =
      (typeof obj.thread_id === 'string' && obj.thread_id) ||
      (typeof obj.session_id === 'string' && obj.session_id) ||
      undefined;
    const type = typeof obj.type === 'string' ? obj.type : '';
    const item = obj.item as Record<string, unknown> | undefined;
    if (type === 'item.completed' && item) {
      if (typeof item.text === 'string') {
        return {
          sessionId,
          textChunk: item.text,
          activity: item.text.slice(0, 140),
          candidateHandoffJson: item.text.includes('"whatWasImplemented"') ? item.text : undefined,
        };
      }
      if (typeof item.command === 'string') {
        return { sessionId, activity: `cmd: ${item.command}` };
      }
    }
    if (type === 'error' || obj.error) {
      return {
        sessionId,
        isError: true,
        errorMessage: String(obj.message || obj.error || 'Codex error'),
      };
    }
    return { sessionId, activity: type ? `event: ${type}` : undefined };
  },
};

const droidAdapter: WorkerCliAdapter = {
  provider: 'droid',
  label: 'Factory Droid CLI',
  binary: 'droid',
  suggestedModels: [
    'custom:magpie/devin/swe-2-flash',
    'claude-opus-5-5',
    'claude-sonnet-4-5',
    'gpt-5-codex',
    'deepseek-reasoner',
  ],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Uses droid exec -o stream-json with -r reasoning effort, --trust-folder, and -s session resume.',
  detect() {
    // Built-in models come from `droid exec --help` (with per-model reasoning
    // effort ladders); custom models come from ~/.factory/settings.json.
    const binPath = resolveBinary('droid');
    const builtin = readDroidBuiltinModels(binPath);
    const custom = readDroidCustomModels();
    const merged: ModelOptionEntry[] = [];
    const seen = new Set<string>();
    for (const entry of builtin) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      merged.push({
        id: entry.id,
        label: entry.label,
        ...(entry.efforts && entry.efforts.length > 0 ? { supportedReasoningEfforts: entry.efforts } : {}),
        ...(entry.defaultEffort ? { defaultReasoningEffort: entry.defaultEffort } : {}),
      });
    }
    for (const entry of custom) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      merged.push(entry);
    }
    for (const id of this.suggestedModels) {
      if (!seen.has(id)) {
        merged.push({ id, label: id });
        seen.add(id);
      }
    }
    return makeDetect(this, merged);
  },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('droid') || 'droid';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '-o',
        'stream-json',
        '-m',
        params.model,
        '-r',
        params.reasoningEffort,
        '--auto',
        'high',
        '--trust-folder',
        '--cwd',
        params.worktreePath,
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('droid') || 'droid';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        'exec',
        '-o',
        'stream-json',
        '-s',
        sessionId,
        '-m',
        params.model,
        '-r',
        params.reasoningEffort,
        '--auto',
        'high',
        '--trust-folder',
        '--cwd',
        params.worktreePath,
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 180) || undefined };
    const sessionId =
      (typeof obj.session_id === 'string' && obj.session_id) ||
      (typeof obj.sessionId === 'string' && obj.sessionId) ||
      undefined;
    const type = typeof obj.type === 'string' ? obj.type : '';
    if (type === 'tool_call') {
      const toolLabel = typeof obj.toolName === 'string' ? obj.toolName : String(obj.toolId || 'tool');
      return { sessionId, activity: `tool: ${toolLabel}` };
    }
    if (type === 'completion') {
      const finalText = typeof obj.finalText === 'string' ? obj.finalText : undefined;
      return {
        sessionId,
        textChunk: finalText,
        activity: finalText ? finalText.slice(0, 140) : 'Completed',
        candidateHandoffJson:
          finalText && finalText.includes('"whatWasImplemented"') ? finalText : undefined,
      };
    }
    const text =
      (typeof obj.finalText === 'string' && obj.finalText) ||
      (typeof obj.text === 'string' && obj.text) ||
      (typeof obj.result === 'string' && obj.result) ||
      (typeof obj.message === 'string' && obj.message) ||
      undefined;
    return {
      sessionId,
      textChunk: text,
      activity: text ? text.slice(0, 140) : type ? `event: ${type}` : undefined,
      isError: type === 'error' || Boolean(obj.error),
      errorMessage: obj.error ? String(obj.error) : undefined,
      candidateHandoffJson: text && text.includes('"whatWasImplemented"') ? text : undefined,
    };
  },
};

const piAdapter: WorkerCliAdapter = {
  provider: 'pi',
  label: 'Pi CLI',
  binary: 'pi',
  suggestedModels: ['deepseek/deepseek-reasoner', 'deepseek/deepseek-chat', 'openai/gpt-5-codex', 'anthropic/claude-sonnet-4'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Headless adapter for pi coding agent (--mode json, --model, --thinking, --print, --session).',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('pi') || 'pi';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '--mode',
        'json',
        '--model',
        params.model,
        '--thinking',
        params.reasoningEffort,
        '--print',
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('pi') || 'pi';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '--mode',
        'json',
        '--session',
        sessionId,
        '--model',
        params.model,
        '--thinking',
        params.reasoningEffort,
        '--print',
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (obj) {
      const type = typeof obj.type === 'string' ? obj.type : '';
      // Session header line: {"type":"session","id":"..."} is emitted first in
      // --mode json and carries the resumable session id.
      if (type === 'session') {
        return {
          sessionId: typeof obj.id === 'string' ? obj.id : undefined,
          activity: 'session started',
        };
      }
      const sessionId =
        (typeof obj.sessionId === 'string' && obj.sessionId) ||
        (typeof obj.session_id === 'string' && obj.session_id) ||
        undefined;
      if (type === 'tool_execution_start' || type === 'tool_execution_update') {
        const toolName = typeof obj.toolName === 'string' ? obj.toolName : 'tool';
        return { sessionId, activity: `tool: ${toolName}` };
      }
      if (type === 'tool_execution_end') {
        const toolName = typeof obj.toolName === 'string' ? obj.toolName : 'tool';
        return {
          sessionId,
          activity: `tool: ${toolName}`,
          isError: obj.isError === true,
        };
      }
      const message = obj.message as Record<string, unknown> | undefined;
      const messageText = extractPiMessageText(message);
      if (type === 'message_end' && message) {
        const role = typeof message.role === 'string' ? message.role : '';
        const stopReason = typeof message.stopReason === 'string' ? message.stopReason : '';
        const errorMessage =
          typeof message.errorMessage === 'string' && message.errorMessage
            ? message.errorMessage
            : undefined;
        const isError = stopReason === 'error' || stopReason === 'aborted' || Boolean(errorMessage);
        return {
          sessionId,
          textChunk: role === 'assistant' ? messageText : undefined,
          activity: messageText
            ? messageText.slice(0, 140)
            : role
              ? `message: ${role}`
              : undefined,
          isError,
          errorMessage: isError ? errorMessage || messageText || 'pi error' : undefined,
          candidateHandoffJson:
            messageText && messageText.includes('"whatWasImplemented"') ? messageText : undefined,
        };
      }
      if (type === 'error') {
        return {
          sessionId,
          isError: true,
          errorMessage: typeof obj.error === 'string' ? obj.error : 'pi error',
        };
      }
      if (type === 'agent_start' || type === 'turn_start') {
        return { sessionId, activity: `event: ${type}` };
      }
      // message_update / turn_end / agent_end and anything else: surface any
      // text we can extract, otherwise stay quiet.
      const text = messageText || (typeof obj.text === 'string' ? obj.text : undefined);
      return {
        sessionId,
        textChunk: type === 'agent_end' ? text : undefined,
        activity: text ? text.slice(0, 140) : type ? `event: ${type}` : undefined,
        candidateHandoffJson: text && text.includes('"whatWasImplemented"') ? text : undefined,
      };
    }
    return {
      textChunk: line,
      activity: line.trim().slice(0, 140) || undefined,
      candidateHandoffJson: line.includes('"whatWasImplemented"') ? line : undefined,
    };
  },
};

function extractPiMessageText(message: Record<string, unknown> | undefined): string | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const content = message.content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as Record<string, unknown>).type === 'text' &&
      typeof (block as Record<string, unknown>).text === 'string'
    ) {
      parts.push((block as Record<string, unknown>).text as string);
    }
  }
  const joined = parts.join('\n').trim();
  return joined.length > 0 ? joined : undefined;
}

/**
 * Claude Code `--effort` accepts low/medium/high only; richer effort ladders
 * from other providers collapse onto that range.
 */
export function mapClaudeEffort(effort: string): 'low' | 'medium' | 'high' {
  switch (effort) {
    case 'none':
    case 'off':
    case 'minimal':
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    default:
      return 'high';
  }
}

const claudeAdapter: WorkerCliAdapter = {
  provider: 'claude',
  label: 'Claude Code CLI',
  binary: 'claude',
  suggestedModels: ['sonnet', 'opus', 'haiku'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Uses claude -p --output-format stream-json with --resume support.',
  detect() { return makeDetect(this); },
  buildStartCommand(params: WorkerStartParams): WorkerCommandSpec {
    const cmd = resolveBinary('claude') || 'claude';
    const brief = buildWorkerBrief(params);
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--dangerously-skip-permissions',
        '--model',
        params.model,
        '--effort',
        mapClaudeEffort(params.reasoningEffort),
        brief,
      ],
    };
  },
  buildResumeCommand(params: WorkerStartParams, sessionId: string, message: string): WorkerCommandSpec {
    const cmd = resolveBinary('claude') || 'claude';
    return {
      command: cmd,
      cwd: params.worktreePath,
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--dangerously-skip-permissions',
        '--resume',
        sessionId,
        '--model',
        params.model,
        '--effort',
        mapClaudeEffort(params.reasoningEffort),
        message,
      ],
    };
  },
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 140) || undefined };
    const sessionId = typeof obj.session_id === 'string' ? obj.session_id : undefined;
    const result = typeof obj.result === 'string' ? obj.result : undefined;
    return {
      sessionId,
      textChunk: result,
      activity: result ? result.slice(0, 140) : typeof obj.type === 'string' ? `event: ${obj.type}` : undefined,
      isError: obj.is_error === true || obj.type === 'error',
      errorMessage: obj.is_error ? String(obj.result || 'Claude error') : undefined,
      candidateHandoffJson: result && result.includes('"whatWasImplemented"') ? result : undefined,
    };
  },
};

const ANTIGRAVITY_EFFORT_RE = /-(low|medium|high|xhigh|max)$/;

/** `agy models` prints one "id<TAB>label" per line. Most IDs end with their one effort. */
export function parseAntigravityModels(output: string): ModelOptionEntry[] {
  return output.split('\n').flatMap((line) => {
    const [id, label] = line.split('\t').map((part) => part.trim());
    if (!id || !label) return [];
    const effort = ANTIGRAVITY_EFFORT_RE.exec(id)?.[1];
    return [{ id, label, ...(effort && { supportedReasoningEfforts: [effort], defaultReasoningEffort: effort }) }];
  });
}

let antigravityModels: ModelOptionEntry[] = [];
let antigravityModelsLoading: Promise<void> | null = null;

/** Starts agy, which goes online. So only what shows the list asks for it, never a plain scan. */
export function loadAntigravityModels(): Promise<void> {
  const binPath = resolveBinary(WORKER_ADAPTERS.antigravity.binary);
  if (!binPath || antigravityModels.length > 0) return Promise.resolve();
  antigravityModelsLoading ??= new Promise<void>((resolve) => {
    // Not signed in, or offline: the list stays empty, and the next call asks again.
    execFile(binPath, ['models'], { timeout: 15_000 }, (err, stdout) => {
      antigravityModels = err ? [] : parseAntigravityModels(stdout);
      antigravityModelsLoading = null;
      cachedClis = null;
      resolve();
    });
  });
  return antigravityModelsLoading;
}

function antigravityArgs(params: WorkerStartParams, prompt: string, sessionId?: string): WorkerCommandSpec {
  return {
    command: resolveBinary('agy') || 'agy',
    cwd: params.worktreePath,
    args: [
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      ...(sessionId ? ['--conversation', sessionId] : []),
      ...(params.model && params.model !== 'inherit' ? ['--model', params.model] : []),
      // A model that names its effort has no other.
      ...(!ANTIGRAVITY_EFFORT_RE.test(params.model) && ANTIGRAVITY_EFFORT_RE.test(`-${params.reasoningEffort}`)
        ? ['--effort', params.reasoningEffort] : []),
      '-p', prompt,
    ],
  };
}

const asObject = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

const antigravityAdapter: WorkerCliAdapter = {
  provider: 'antigravity',
  label: 'Antigravity CLI',
  binary: 'agy',
  suggestedModels: ['inherit'],
  supportsResume: true,
  supportsOutputSchema: false,
  notes: 'Uses agy -p --output-format stream-json with --conversation support.',
  detect() {
    return makeDetect(this, antigravityModels.length > 0 ? [{ id: 'inherit', label: 'Default' }, ...antigravityModels] : undefined);
  },
  buildStartCommand: (params) => antigravityArgs(params, buildWorkerBrief(params)),
  buildResumeCommand: (params, sessionId, message) => antigravityArgs(params, message, sessionId),
  parseEventLine(line: string): ParsedCliEvent {
    const obj = safeJsonParse(line);
    if (!obj) return { activity: line.trim().slice(0, 140) || undefined };
    const step = asObject(obj.step_update);
    const result = asObject(obj.result);
    const id = obj.conversation_id ?? step?.conversation_id ?? result?.conversation_id;
    const sessionId = typeof id === 'string' && id ? id : undefined;
    if (result) {
      const text = typeof result.response === 'string' ? result.response.trim() : '';
      const isError = result.status !== 'SUCCESS';
      return {
        // An error can name a conversation that was never there.
        sessionId: isError ? undefined : sessionId,
        textChunk: text || undefined,
        activity: text.slice(0, 140) || undefined,
        isError,
        errorMessage: isError ? String(result.error || 'Antigravity error') : undefined,
        candidateHandoffJson: text.includes('"whatWasImplemented"') ? text : undefined,
      };
    }
    if (step?.step_type === 'tool') return { sessionId, activity: `tool: ${step.tool_name}` };
    // Replies arrive in pieces. The result has the whole.
    return { sessionId, activity: step ? undefined : 'session started' };
  },
};

/** The host's own subagents: the server only writes their brief, and the conversation starts them. */
function nativeAdapter(cli: WorkerCliAdapter, label: string, suggestedModels: string[]): WorkerCliAdapter {
  const none = (params: WorkerStartParams): WorkerCommandSpec => ({ command: '', args: [], cwd: params.worktreePath });
  return {
    ...cli, label, suggestedModels, binary: null,
    notes: 'Returns a prepared brief for a subagent of the conversation.',
    buildStartCommand: none,
    buildResumeCommand: none,
    parseEventLine: (line) => ({ activity: line.trim().slice(0, 140) || undefined }),
  };
}

/** Every provider as a CLI. A worker that one host started this way can be resumed from the other. */
export const CLI_ADAPTERS: Record<WorkerProvider, WorkerCliAdapter> = {
  codex: codexAdapter,
  droid: droidAdapter,
  pi: piAdapter,
  claude: claudeAdapter,
  antigravity: antigravityAdapter,
};

const nativeAdapters = {
  claude: nativeAdapter(claudeAdapter, 'Claude Subagent', ['inherit', 'sonnet', 'opus', 'haiku']),
  antigravity: nativeAdapter(antigravityAdapter, 'Antigravity Subagent', ['inherit', 'flash', 'pro']),
};

export const WORKER_ADAPTERS = { ...CLI_ADAPTERS };
if (NATIVE_PROVIDER) WORKER_ADAPTERS[NATIVE_PROVIDER] = nativeAdapters[NATIVE_PROVIDER];

// Process-level cache of the last full CLI scan. The UI polls snapshots every
// few seconds; without this, every poll would rescan the filesystem and spawn
// `--version` subprocesses for each discovered binary.
let cachedClis: DetectedCliInfo[] | null = null;

function overlayInstallStates(clis: DetectedCliInfo[]): DetectedCliInfo[] {
  // Re-apply live install state so progress updates surface immediately even
  // when the scan itself is served from cache.
  return clis.map((cli) => {
    const state = installStates.get(cli.provider);
    if (!state) return cli;
    return { ...cli, installState: state.state, installMessage: state.message ?? null };
  });
}

export function detectAllClis(opts?: { refreshCache?: boolean }): DetectedCliInfo[] {
  if (opts?.refreshCache === true || cachedClis === null) {
    if (opts?.refreshCache === true) invalidateVersionCache();
    cachedClis = Object.values(WORKER_ADAPTERS).map((a) => a.detect());
    return overlayInstallStates(cachedClis);
  }
  return overlayInstallStates(cachedClis);
}

export function invalidateCliCache(): void {
  cachedClis = null;
  invalidateVersionCache();
  droidHelpCache = null;
}

// === One-click CLI Install (Orca/T3-style) ===

export interface CliInstallResult {
  started: boolean;
  error?: string;
  cli: DetectedCliInfo;
}

function enrichedInstallEnv(): NodeJS.ProcessEnv {
  // Rebuild PATH so freshly installed bins under manager dirs are reachable.
  const extra = SEARCH_DIRS.filter((d) => d && !process.env.PATH?.split(path.delimiter).includes(d));
  const merged = [...extra, ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : [])];
  return { ...process.env, PATH: merged.join(path.delimiter) };
}

export function startCliInstall(provider: WorkerProvider): CliInstallResult {
  const adapter = WORKER_ADAPTERS[provider];
  const cli = detectAllClis().find((c) => c.provider === provider) || {
    provider,
    label: adapter?.label || provider,
    binary: adapter?.binary ?? null,
    available: false,
    path: null,
    suggestedModels: adapter?.suggestedModels ?? [],
    supportsResume: adapter?.supportsResume ?? false,
    supportsOutputSchema: adapter?.supportsOutputSchema ?? false,
  };

  if (!adapter || adapter.binary === null) {
    return {
      started: false,
      error:
        adapter
          ? `${adapter.label} is built in and does not require installation.`
          : `No installer available for provider "${provider}".`,
      cli,
    };
  }

  const spec = CLI_INSTALL_SPECS[provider];
  if (!spec || !spec.command) {
    return {
      started: false,
      error: `No allowlisted install command for "${provider}".`,
      cli,
    };
  }

  const existing = installStates.get(provider);
  if (existing?.state === 'installing' || activeInstallChildren.has(provider)) {
    return { started: false, error: 'Already installing', cli };
  }

  installStates.set(provider, { state: 'installing', message: null });

  const env = enrichedInstallEnv();
  const isWindows = process.platform === 'win32';
  const shell = isWindows ? null : process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
  const args = shell ? ['-lc', spec.command] : ['/bin/sh', '-c', spec.command];
  const file = shell ?? 'sh';

  let child: ChildProcess;
  try {
    child = spawn(file, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    });
  } catch (err) {
    const message = truncateMessage(`Failed to spawn installer: ${err instanceof Error ? err.message : String(err)}`);
    installStates.set(provider, { state: 'error', message });
    return {
      started: false,
      error: message,
      cli: { ...cli, installState: 'error', installMessage: message },
    };
  }

  activeInstallChildren.set(provider, child);
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${chunk.toString()}`.slice(-4000);
  });
  child.stdout?.on('data', () => {
    // Discard installer stdout; keep the event loop unblocked.
  });

  const timeout = setTimeout(() => {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000).unref();
  }, INSTALL_TIMEOUT_MS);
  timeout.unref?.();

  child.on('error', (err) => {
    clearTimeout(timeout);
    activeInstallChildren.delete(provider);
    invalidateCliCache();
    const message = truncateMessage(`Installer failed to start: ${err.message}`);
    installStates.set(provider, { state: 'error', message });
  });

  child.on('close', (code, signal) => {
    clearTimeout(timeout);
    activeInstallChildren.delete(provider);
    invalidateCliCache();
    if (code === 0) {
      invalidateVersionCache();
      const refreshed = detectAllClis({ refreshCache: true }).find((c) => c.provider === provider);
      const found = refreshed && refreshed.available;
      const message = found
        ? spec.postInstallHint || 'Installed.'
        : 'Install finished but binary was not found on PATH yet. Restart the app or add it to PATH.';
      installStates.set(provider, { state: 'installed', message });
    } else {
      const tail = stderrTail.trim().split('\n').pop() || `exit code ${code ?? signal ?? 'unknown'}`;
      installStates.set(provider, {
        state: 'error',
        message: truncateMessage(`Install failed: ${tail}`),
      });
    }
  });

  return {
    started: true,
    cli: { ...cli, installState: 'installing', installMessage: null },
  };
}

// === Auto-connect profile fallback ===

/** The host's own subagents come last, because they are always there. */
const PROVIDER_PRIORITY: WorkerProvider[] = [
  ...(['droid', 'codex', 'claude', 'pi', 'antigravity'] as const).filter((provider) => provider !== NATIVE_PROVIDER),
  ...(NATIVE_PROVIDER ? [NATIVE_PROVIDER] : []),
];

// 未安装任何 CLI 时保留有效的外部配置，供设置页引导安装。
export function defaultExternalProfile(): WorkerProfileSelection {
  const cli = firstAvailableCli(detectAllClis());
  if (cli) return selectionForCli(cli, 'high');
  const fallback = CLI_ADAPTERS[PROVIDER_PRIORITY[0]];
  return { provider: fallback.provider, model: fallback.suggestedModels[0] ?? 'inherit', reasoningEffort: 'high' };
}

function firstAvailableCli(clis: DetectedCliInfo[]) {
  for (const provider of PROVIDER_PRIORITY) {
    const cli = clis.find(c => c.provider === provider && c.available);
    if (cli) return cli;
  }
}

/** A CLI's own first model (or the one asked for), with an effort that model accepts. */
function selectionForCli(
  cli: DetectedCliInfo,
  reasoningEffort: ReasoningEffort,
  requestedModel?: string
): WorkerProfileSelection {
  const model = requestedModel || cli.modelOptions?.[0]?.id || cli.suggestedModels?.[0] || 'inherit';
  const option = cli.modelOptions?.find((m) => m.id === model);
  if (option?.supportedReasoningEfforts?.length && !option.supportedReasoningEfforts.includes(reasoningEffort)) {
    const fallback = ReasoningEffortSchema.safeParse(option.defaultReasoningEffort);
    if (fallback.success) return { provider: cli.provider, model, reasoningEffort: fallback.data };
  }
  return { provider: cli.provider, model, reasoningEffort };
}

/**
 * Selection for a CLI the caller named. A saved model only fits the CLI it was
 * saved for, so `saved` (most specific first) counts only when its CLI matches.
 */
export function profileForProvider(
  detectedClis: DetectedCliInfo[],
  provider: WorkerProvider,
  saved: [WorkerProfileSelection, ...WorkerProfileSelection[]],
  requestedModel?: string
): WorkerProfileSelection {
  const match = saved.find((selection) => selection.provider === provider);
  if (match) return requestedModel ? { ...match, model: requestedModel } : match;
  const cli = detectedClis.find((c) => c.provider === provider) ?? WORKER_ADAPTERS[provider].detect();
  return selectionForCli(cli, saved[0].reasoningEffort, requestedModel);
}

export function pickBestAvailableProfile(
  detectedClis: DetectedCliInfo[],
  current: WorkerProfileSelection
): WorkerProfileSelection {
  if (detectedClis.some(c => c.provider === current.provider && c.available)) return current;
  const cli = firstAvailableCli(detectedClis);
  return cli ? selectionForCli(cli, current.reasoningEffort) : current;
}
