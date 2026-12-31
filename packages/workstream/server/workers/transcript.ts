import { isRegisteredHost } from '../host-types.js';
import { eventWindow } from './event-window.js';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, type OrchestratorHost } from '../data-dir.js';
import type {
  ProducedFileRef,
  TranscriptAction,
  TranscriptActionKind,
  TranscriptEntry,
  TranscriptRound,
  TranscriptRoundStatus,
  TranscriptSegment,
  TranscriptWorkStep,
  WorkerProvider,
  WorkerTranscript,
} from '../types.js';

function classifyTool(toolName: string): TranscriptActionKind {
  const n = toolName.toLowerCase();
  if (n === 'create' || n === 'write_file' || n === 'write') return 'create';
  if (n === 'edit' || n === 'edit_file' || n === 'applypatch' || n === 'multiedit' || n === 'notebookedit') {
    return 'edit';
  }
  if (n === 'execute' || n === 'run_command' || n === 'bash' || n === 'shell') return 'command';
  if (n === 'read' || n === 'read_file' || n === 'view_file') return 'read';
  if (['grep', 'glob', 'search', 'ls', 'find', 'web_search', 'websearch'].includes(n)) {
    return 'search';
  }
  return 'other';
}

function summarizeActionGroup(actions: TranscriptAction[]): {
  summary: string;
  counts: { created: number; edited: number; commands: number; other: number };
} {
  let created = 0;
  let edited = 0;
  let commands = 0;
  let other = 0;
  for (const a of actions) {
    if (a.kind === 'create') created += 1;
    else if (a.kind === 'edit') edited += 1;
    else if (a.kind === 'command') commands += 1;
    else other += 1;
  }
  const parts: string[] = [];
  if (created > 0) parts.push(`Created ${created} file${created === 1 ? '' : 's'}`);
  if (edited > 0) parts.push(`made ${edited} edit${edited === 1 ? '' : 's'}`);
  if (commands > 0) parts.push(`ran ${commands} command${commands === 1 ? '' : 's'}`);
  if (other > 0) parts.push(`performed ${other} other action${other === 1 ? '' : 's'}`);

  let summary = '';
  if (parts.length === 1) {
    summary = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  } else if (parts.length === 2) {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)} and ${parts[1]}`;
  } else if (parts.length > 2) {
    summary = `${parts[0].charAt(0).toUpperCase() + parts[0].slice(1)}, ${parts
      .slice(1, -1)
      .join(', ')}, and ${parts[parts.length - 1]}`;
  } else {
    summary = `Performed ${actions.length} action${actions.length === 1 ? '' : 's'}`;
  }
  return { summary, counts: { created, edited, commands, other } };
}

function extractFilePathFromParams(params: Record<string, unknown> | undefined): string | null {
  if (!params) return null;
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'target_file', 'filename']) {
    const val = params[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return null;
}

function buildActionDetail(
  kind: TranscriptActionKind,
  toolName: string,
  params: Record<string, unknown> | undefined
): { label: string; detail?: string } {
  if (!params) return { label: toolName };
  if (kind === 'command') {
    const cmd = params.command || params.CommandLine || params.cmd;
    if (typeof cmd === 'string') {
      const clean = cmd.replace(/\s+/g, ' ').trim();
      return { label: toolName, detail: clean.slice(0, 180) };
    }
  }
  const fp = extractFilePathFromParams(params);
  if (fp) return { label: toolName, detail: path.basename(fp) };
  if (typeof params.pattern === 'string') return { label: toolName, detail: params.pattern };
  if (typeof params.query === 'string') return { label: toolName, detail: params.query };
  return { label: toolName };
}

function safeJson(raw: string): Record<string, unknown> | null {
  const t = raw.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  try {
    return JSON.parse(t) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Best-effort recovery for JSONL `raw` payloads that were truncated mid-string
// (pre-fix `line.slice(0, 4000)`). Returns the user message text if we can pull a
// "text":"... prefix out of a `{"type":"message","role":"user",...}` blob.
function recoverTruncatedUserMessage(raw: string): string | null {
  if (!raw.includes('"type":"message"') || !raw.includes('"role":"user"')) return null;
  const keyIdx = raw.indexOf('"text"');
  if (keyIdx === -1) return null;
  const colonIdx = raw.indexOf(':', keyIdx);
  if (colonIdx === -1) return null;
  let i = colonIdx + 1;
  while (i < raw.length && /\s/.test(raw[i])) i += 1;
  if (raw[i] !== '"') return null;
  i += 1;
  let out = '';
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') {
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i += 2; continue; }
      if (next === 'r') { out += '\r'; i += 2; continue; }
      if (next === 't') { out += '\t'; i += 2; continue; }
      if (next === '"') { out += '"'; i += 2; continue; }
      if (next === '\\') { out += '\\'; i += 2; continue; }
      if (next === 'u' && i + 5 < raw.length) {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
      }
      out += next ?? '';
      i += 2;
      continue;
    }
    if (ch === '"') break;
    out += ch;
    i += 1;
  }
  return out.trim() ? out : null;
}

const THINKING_LIMIT = 4000;

interface RoundBuilder {
  index: number;
  prompt: TranscriptRound['prompt'];
  segments: TranscriptSegment[];
  status?: TranscriptRoundStatus;
  endedAt?: string;
  durationMs?: number;
  producedFilePaths: Set<string>; // absPath keys for dedupe
}

// Consecutive thinking and tool calls share one activity group; any text breaks it.
function addStep(rb: RoundBuilder, step: TranscriptWorkStep) {
  const last = rb.segments[rb.segments.length - 1];
  if (last?.kind === 'activity') last.steps.push(step);
  else rb.segments.push({ kind: 'activity', steps: [step], ts: step.ts });
}

// CLIs usually repeat the last message as their final result, so an identical
// commentary is moved into the conclusion instead of being shown twice.
function concludeRound(rb: RoundBuilder, text: string, ts?: string) {
  rb.segments = rb.segments.map((s) => (s.kind === 'conclusion' ? { ...s, kind: 'commentary' } : s));
  for (let i = rb.segments.length - 1; i >= 0; i--) {
    const s = rb.segments[i];
    if (s.kind === 'commentary' && s.text === text) {
      rb.segments.splice(i, 1);
      break;
    }
  }
  rb.segments.push({ kind: 'conclusion', text, ts });
}

function concludeWithLastCommentary(rb: RoundBuilder) {
  for (let i = rb.segments.length - 1; i >= 0; i--) {
    const s = rb.segments[i];
    if (s.kind === 'conclusion') return;
    if (s.kind === 'commentary') {
      concludeRound(rb, s.text, s.ts);
      return;
    }
  }
}

// How a round without an end marker finished, judged by what came after it.
function inferStatus(next: RoundBuilder, rb: RoundBuilder, provider?: WorkerProvider): TranscriptRoundStatus {
  if (next.prompt.isSteer) return 'interrupted';
  if (next.prompt.kind === 'auto_retry' || rb.segments.some((s) => s.kind === 'error')) return 'failed';
  // These CLIs always report completion, so a missing report means the turn was cut off.
  const reportsCompletion = provider !== undefined && provider !== 'pi';
  return reportsCompletion ? 'interrupted' : 'completed';
}

function finalizeRound(rb: RoundBuilder, fileMap: Map<string, ProducedFileRef>): TranscriptRound {
  let durationMs = rb.durationMs;
  if (durationMs == null && rb.prompt.ts && rb.endedAt) {
    const delta = Date.parse(rb.endedAt) - Date.parse(rb.prompt.ts);
    if (delta >= 0) durationMs = delta;
  }
  const producedFiles: ProducedFileRef[] = [];
  for (const absPath of rb.producedFilePaths) {
    const ref = fileMap.get(absPath);
    if (ref) producedFiles.push(ref);
  }
  return {
    index: rb.index,
    prompt: rb.prompt,
    status: rb.status,
    endedAt: rb.endedAt,
    durationMs,
    segments: rb.segments,
    producedFiles,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Claude and pi carry content either as a plain string or as typed blocks.
function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => asRecord(b)?.text)
    .filter((t): t is string => typeof t === 'string')
    .join('\n');
}

export function parseWorkerTranscript(
  workerId: string,
  eventsPath: string,
  worktreePath?: string | null,
  fallbackWorkspaceRoot?: string | null,
  provider?: WorkerProvider,
  inputBytes = Infinity
): WorkerTranscript & { truncated?: boolean } {
  const entries: TranscriptEntry[] = [];
  const builders: RoundBuilder[] = [];
  const fileMap = new Map<string, ProducedFileRef>();
  const actionById = new Map<string, TranscriptAction>();
  const metrics: WorkerTranscript['metrics'] = {};
  let eventCount = 0;

  let pendingActions: TranscriptAction[] = [];
  let seenBrief = false;
  let lastAssistantText = '';
  let lastPrompt = '';
  // Antigravity sends a reply in pieces.
  let reply = '';

  // Round state — use a ref object so TS doesn't narrow `current` to `null`
  const roundState: { current: RoundBuilder | null } = { current: null };
  // pi --print streams its answer as plain text lines.
  let textLines: string[] = [];
  let textTs: string | undefined;

  const flushActions = () => {
    if (pendingActions.length === 0) return;
    const { summary, counts } = summarizeActionGroup(pendingActions);
    entries.push({
      type: 'action_group',
      summary,
      counts,
      actions: pendingActions,
      ts: pendingActions[0].ts,
    });
    pendingActions = [];
  };

  const startNewRound = (
    kind: TranscriptRound['prompt']['kind'],
    text: string,
    ts?: string,
    isSteer?: boolean
  ): RoundBuilder => {
    const rb: RoundBuilder = {
      index: builders.length + 1,
      prompt: { kind, text, ts, isSteer },
      segments: [],
      producedFilePaths: new Set(),
    };
    builders.push(rb);
    roundState.current = rb;
    lastPrompt = text;
    // Codex restarts item ids on every resume.
    actionById.clear();
    return rb;
  };

  // Guarantees a round exists whenever a reply event arrives.
  const ensureRound = (ts?: string, briefText = 'Task brief'): RoundBuilder =>
    roundState.current ?? startNewRound('orchestrator', briefText, ts);

  const addAssistantText = (text: string, ts?: string) => {
    flushActions();
    const rb = ensureRound(ts);
    lastAssistantText = text;
    entries.push({ type: 'assistant_message', text, ts });
    rb.segments.push({ kind: 'commentary', text, ts });
    rb.endedAt = ts ?? rb.endedAt;
  };

  const addThinking = (raw: unknown, ts?: string) => {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) return;
    const rb = ensureRound(ts);
    addStep(rb, { kind: 'thinking', text: text.slice(0, THINKING_LIMIT), ts });
    rb.endedAt = ts ?? rb.endedAt;
  };

  const addError = (text: string, ts?: string) => {
    flushActions();
    const rb = ensureRound(ts, '');
    entries.push({ type: 'error', text, ts });
    rb.segments.push({ kind: 'error', text, ts });
    rb.endedAt = ts ?? rb.endedAt;
  };

  const addAction = (
    id: string,
    toolName: string,
    params: Record<string, unknown> | undefined,
    ts?: string
  ) => {
    const rb = ensureRound(ts);
    const kind = classifyTool(toolName);
    const { label, detail } = buildActionDetail(kind, toolName, params);
    const action: TranscriptAction = { id, kind, toolName, label, detail, ts };
    pendingActions.push(action);
    actionById.set(id, action);
    addStep(rb, { kind: 'action', action, ts });
    rb.endedAt = ts ?? rb.endedAt;
    if (kind === 'create' || kind === 'edit') {
      const fp = extractFilePathFromParams(params);
      if (fp) recordProducedFile(fp, kind === 'create' ? 'created' : 'edited');
    }
  };

  const setResult = (id: string, isError: boolean, output: string, ts?: string) => {
    const action = actionById.get(id);
    if (!action) return;
    if (isError) action.isError = true;
    if (output.trim()) action.outputPreview = output.trim().slice(0, 600);
    if (roundState.current) roundState.current.endedAt = ts ?? roundState.current.endedAt;
  };

  // The CLI's own end-of-turn report.
  const finishRound = (status: TranscriptRoundStatus, finalText: string, ts?: string) => {
    flushActions();
    const rb = ensureRound(ts);
    rb.status = status;
    rb.endedAt = ts ?? rb.endedAt;
    if (!finalText) return;
    if (finalText !== lastAssistantText) {
      lastAssistantText = finalText;
      entries.push({ type: 'assistant_message', text: finalText, ts });
    }
    concludeRound(rb, finalText, ts);
  };

  const addUsage = (usage: unknown) => {
    const u = asRecord(usage);
    if (typeof u?.input_tokens === 'number') metrics.inputTokens = u.input_tokens;
    if (typeof u?.output_tokens === 'number') metrics.outputTokens = u.output_tokens;
  };

  const flushText = () => {
    const text = textLines.join('\n').trim();
    textLines = [];
    if (text) addAssistantText(text, textTs);
  };

  const recordProducedFile = (rawPath: string, kind: 'created' | 'edited') => {
    if (!rawPath) return;
    // Skip internal handoff JSON writes from produced code/doc cards
    if (rawPath.includes(`/${DATA_DIR}/handoffs/`) || rawPath.includes('handoff-schema.json')) {
      return;
    }
    const baseRoot = worktreePath || fallbackWorkspaceRoot || '';
    const absPath = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(baseRoot || process.cwd(), rawPath);
    // Skip ephemeral temp files (scratch pads, build caches) — they are not
    // deliverables and would clutter the produced-files cards.
    const tmpRoots = ['/tmp', '/private/tmp', '/var/folders', os.tmpdir()]
      .map((p) => path.resolve(p))
      .filter(Boolean);
    if (tmpRoots.some((root) => absPath === root || absPath.startsWith(root + path.sep))) {
      return;
    }
    // When we know the worktree/workspace root, only count files strictly
    // inside it so stray absolute paths outside the checkout are ignored.
    if (baseRoot) {
      const resolvedRoot = path.resolve(baseRoot);
      if (absPath !== resolvedRoot && !absPath.startsWith(resolvedRoot + path.sep)) {
        return;
      }
    }
    const relativePath =
      baseRoot && absPath.startsWith(path.resolve(baseRoot) + path.sep)
        ? path.relative(path.resolve(baseRoot), absPath)
        : rawPath;
    const existing = fileMap.get(absPath);
    if (!existing || (existing.kind === 'edited' && kind === 'created')) {
      const ext = path.extname(absPath).replace(/^\./, '').toLowerCase() || 'file';
      fileMap.set(absPath, {
        name: path.basename(absPath),
        relativePath,
        absPath,
        kind,
        ext,
      });
    }
    // Track which round produced this file
    if (roundState.current) {
      roundState.current.producedFilePaths.add(absPath);
    }
  };

  const window = eventWindow(eventsPath, inputBytes);
  const lines = window.lines.filter(line => line.trim().length > 0);

  const addPrompt = (
    kind: 'orchestrator' | 'user',
    text: string,
    ts?: string,
    isSteer?: boolean,
    host?: OrchestratorHost
  ) => {
    flushActions();
    lastAssistantText = '';
    const rb = startNewRound(kind, text, ts, isSteer);
    if (kind === 'orchestrator') {
      seenBrief = true;
      if (host) rb.prompt.host = host;
      entries.push({ type: 'orchestrator_brief', text, ts, ...(host && { host }) });
    } else {
      entries.push({ type: 'user_followup', text, ts });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const outer = safeJson(lines[i]);
    if (!outer) continue;
    eventCount += 1;
    const outerTs = typeof outer.ts === 'string' ? outer.ts : undefined;
    const raw = typeof outer.raw === 'string' ? outer.raw : null;
    let ev = raw ? safeJson(raw) : null;

    if (provider === 'pi' && raw && typeof ev?.type !== 'string') {
      if (outer.stream === 'stderr') continue;
      if (textLines.length === 0) textTs = outerTs;
      textLines.push(raw);
      if (roundState.current) roundState.current.endedAt = outerTs;
      continue;
    }
    flushText();

    if (typeof outer.text === 'string') {
      if (outer.type === 'user_followup' || outer.type === 'user_steer') {
        addPrompt('user', outer.text, outerTs, outer.type === 'user_steer' || undefined);
        continue;
      }
      if (outer.type === 'orchestrator_brief' || outer.type === 'orchestrator_steer' || outer.type === 'orchestrator_rework') {
        const host = isRegisteredHost(outer.host) ? outer.host : undefined;
        const rb = roundState.current;
        // The retry prompt is machine-written; it belongs to the retry notice.
        if (outer.type === 'orchestrator_rework' && rb?.prompt.kind === 'auto_retry' && !rb.prompt.text) {
          rb.prompt.text = outer.text;
          if (host) rb.prompt.host = host;
          lastPrompt = outer.text;
          lastAssistantText = '';
          continue;
        }
        addPrompt('orchestrator', outer.text, outerTs, outer.type === 'orchestrator_steer' || undefined, host);
        continue;
      }
    }

    if (outer.type === 'auto_retry') {
      flushActions();
      lastAssistantText = '';
      if (roundState.current) roundState.current.status = 'failed';
      const rb = startNewRound('auto_retry', '', outerTs);
      if (typeof outer.attempt === 'number') rb.prompt.attempt = outer.attempt;
      if (typeof outer.limit === 'number') rb.prompt.limit = outer.limit;
      continue;
    }

    if (outer.type === 'interrupted') {
      const rb = roundState.current;
      if (rb) {
        rb.status ??= 'interrupted';
        rb.endedAt = outerTs ?? rb.endedAt;
      }
      continue;
    }

    // Native Antigravity runs emit no stream of their own; the Handoff is their reply.
    if (outer.type === 'native_brief_ready') {
      ensureRound(outerTs, '');
      continue;
    }

    if (outer.type === 'error' && typeof outer.message === 'string') {
      addError(outer.message, outerTs);
      continue;
    }

    if (!raw) continue;
    if (!ev) {
      // Backward-compat: recover user messages truncated by the old 4KB slice.
      const recovered = recoverTruncatedUserMessage(raw);
      if (recovered) {
        flushActions();
        lastAssistantText = '';
        if (!seenBrief) addPrompt('orchestrator', recovered, outerTs);
      }
      continue;
    }

    const evType = typeof ev.type === 'string' ? ev.type : '';
    const evTs =
      typeof ev.timestamp === 'number'
        ? new Date(ev.timestamp).toISOString()
        : outerTs;

    // === Antigravity stream-json ===
    const step = asRecord(ev.step_update);
    if (step) {
      const id = `agy_${step.step_index}`;
      if (step.step_type === 'tool') {
        const info = asRecord(step.tool_info);
        // The same step comes when it starts and when it is done.
        if (!actionById.has(id)) addAction(id, String(step.tool_name || 'Tool'), asRecord(info?.parameters), evTs);
        if (step.state !== 'ACTIVE') {
          const output = typeof info?.output === 'string' ? info.output : '';
          setResult(id, step.state === 'ERROR' || /^Command exited with code [1-9]/.test(output), output, evTs);
        }
      } else if (step.step_type === 'agent_response') {
        if (typeof step.text_delta === 'string') reply += step.text_delta;
        if (step.state !== 'ACTIVE') {
          if (reply.trim()) addAssistantText(reply.trim(), evTs);
          reply = '';
        }
      }
      continue;
    }
    const outcome = ev.event === 'result' ? asRecord(ev.result) : undefined;
    if (outcome) {
      const seconds = outcome.duration_seconds;
      if (typeof seconds === 'number') metrics.durationMs = Math.round(seconds * 1000);
      if (typeof outcome.num_turns === 'number') metrics.numTurns = outcome.num_turns;
      addUsage(outcome.usage);
      if (outcome.status === 'SUCCESS') {
        finishRound('completed', typeof outcome.response === 'string' ? outcome.response.trim() : '', evTs);
      } else {
        addError(String(outcome.error || 'Worker error'), evTs);
        if (roundState.current) roundState.current.status = 'failed';
      }
      continue;
    }

    // === Droid / generic stream-json ===
    if (evType === 'message') {
      const role = typeof ev.role === 'string' ? ev.role : '';
      const text = typeof ev.text === 'string' ? ev.text.trim() : '';
      if (!text) continue;
      if (role === 'user') {
        flushActions();
        // An echo of the current prompt (buildWorkerBrief wraps it) must not
        // open a duplicate round.
        const promptMatches =
          lastPrompt.length > 0 &&
          (text === lastPrompt || text.includes(lastPrompt) || lastPrompt.includes(text));
        if (seenBrief && roundState.current && promptMatches) continue;
        if (!seenBrief) {
          addPrompt('orchestrator', text, evTs);
        } else {
          // Avoid duplicating a user_followup marker we already logged
          const prev = entries[entries.length - 1];
          if (!(prev && prev.type === 'user_followup' && prev.text.trim() === text)) {
            addPrompt('user', text, evTs);
          }
        }
      } else if (role === 'assistant') {
        addAssistantText(text, evTs);
      }
      continue;
    }

    if (evType === 'reasoning') {
      addThinking(ev.text, evTs);
      continue;
    }

    if (evType === 'tool_call') {
      const toolName =
        typeof ev.toolName === 'string'
          ? ev.toolName
          : typeof ev.toolId === 'string'
            ? ev.toolId
            : 'Tool';
      addAction(typeof ev.id === 'string' ? ev.id : `act_${i}`, toolName, asRecord(ev.parameters), evTs);
      continue;
    }

    if (evType === 'tool_result') {
      setResult(
        typeof ev.id === 'string' ? ev.id : '',
        ev.isError === true,
        typeof ev.value === 'string' ? ev.value : '',
        evTs
      );
      continue;
    }

    if (evType === 'completion') {
      if (typeof ev.durationMs === 'number') metrics.durationMs = ev.durationMs;
      if (typeof ev.numTurns === 'number') metrics.numTurns = ev.numTurns;
      addUsage(ev.usage);
      finishRound('completed', typeof ev.finalText === 'string' ? ev.finalText.trim() : '', evTs);
      if (typeof ev.durationMs === 'number' && roundState.current) {
        roundState.current.durationMs = ev.durationMs;
      }
      continue;
    }

    // === Codex JSONL events ===
    const item = asRecord(ev.item);
    if ((evType === 'item.started' || evType === 'item.completed') && item) {
      const done = evType === 'item.completed';
      const itemType = typeof item.type === 'string' ? item.type : '';
      const id = typeof item.id === 'string' ? item.id : `cx_${i}`;
      // item.started and item.completed describe the same call.
      if (typeof item.command === 'string') {
        if (!actionById.has(id)) addAction(id, 'Execute', { command: item.command }, evTs);
        setResult(
          id,
          typeof item.exit_code === 'number' && item.exit_code !== 0,
          typeof item.aggregated_output === 'string' ? item.aggregated_output : '',
          evTs
        );
      } else if (itemType === 'mcp_tool_call') {
        if (!actionById.has(id)) {
          addAction(id, typeof item.tool === 'string' ? item.tool : 'mcp', asRecord(item.arguments), evTs);
        }
        setResult(id, item.status === 'failed', '', evTs);
      } else if (!done) {
        continue;
      } else if (itemType === 'file_change' && Array.isArray(item.changes)) {
        item.changes.forEach((change, n) => {
          const c = asRecord(change);
          if (typeof c?.path !== 'string') return;
          addAction(`${id}_${n}`, c.kind === 'add' ? 'Create' : 'Edit', { file_path: c.path }, evTs);
        });
      } else if (itemType === 'web_search') {
        addAction(id, 'web_search', { query: item.query }, evTs);
      } else if (itemType === 'reasoning') {
        addThinking(item.text, evTs);
      } else if (itemType === 'error' && typeof item.message === 'string') {
        addError(item.message, evTs);
      } else if (typeof item.text === 'string' && item.text.trim()) {
        addAssistantText(item.text.trim(), evTs);
      }
      continue;
    }

    if (evType === 'turn.completed') {
      flushActions();
      const rb = ensureRound(evTs);
      addUsage(ev.usage);
      rb.status = 'completed';
      rb.endedAt = evTs ?? rb.endedAt;
      concludeWithLastCommentary(rb);
      continue;
    }

    if (evType === 'turn.failed') {
      addError(String(asRecord(ev.error)?.message || 'Worker error'), evTs);
      if (roundState.current) roundState.current.status = 'failed';
      continue;
    }

    // === Claude stream-json ===
    const message = asRecord(ev.message);
    if ((evType === 'assistant' || evType === 'user') && message) {
      const blocks = Array.isArray(message.content) ? message.content : [];
      for (const [n, value] of blocks.entries()) {
        const block = asRecord(value);
        if (!block) continue;
        if (block.type === 'tool_result') {
          setResult(String(block.tool_use_id), block.is_error === true, blockText(block.content), evTs);
        } else if (evType !== 'assistant') {
          continue;
        } else if (block.type === 'tool_use') {
          addAction(
            typeof block.id === 'string' ? block.id : `cl_${i}_${n}`,
            String(block.name || 'Tool'),
            asRecord(block.input),
            evTs
          );
        } else if (ev.parent_tool_use_id) {
          // Subagent chatter is not the worker talking.
          continue;
        } else if (block.type === 'thinking') {
          addThinking(block.thinking, evTs);
        } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          addAssistantText(block.text.trim(), evTs);
        }
      }
      continue;
    }

    if (evType === 'result') {
      const text = typeof ev.result === 'string' ? ev.result.trim() : '';
      if (typeof ev.duration_ms === 'number') metrics.durationMs = ev.duration_ms;
      if (typeof ev.num_turns === 'number') metrics.numTurns = ev.num_turns;
      addUsage(ev.usage);
      if (ev.is_error === true) {
        addError(text || String(ev.subtype || 'Worker error'), evTs);
        if (roundState.current) roundState.current.status = 'failed';
      } else {
        finishRound('completed', text, evTs);
      }
      if (typeof ev.duration_ms === 'number' && roundState.current) {
        roundState.current.durationMs = ev.duration_ms;
      }
      continue;
    }

    // === pi JSON mode ===
    if (evType === 'message_end' && message) {
      if (message.role !== 'assistant') continue;
      const blocks = Array.isArray(message.content) ? message.content : [];
      for (const value of blocks) {
        const block = asRecord(value);
        if (block?.type === 'thinking') addThinking(block.thinking, evTs);
        else if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          addAssistantText(block.text.trim(), evTs);
        }
      }
      continue;
    }

    if (evType === 'tool_execution_start') {
      addAction(String(ev.toolCallId), String(ev.toolName || 'Tool'), asRecord(ev.args), evTs);
      continue;
    }

    if (evType === 'tool_execution_end') {
      setResult(String(ev.toolCallId), ev.isError === true, blockText(asRecord(ev.result)?.content), evTs);
      continue;
    }

    if (evType === 'agent_settled') {
      flushActions();
      const rb = ensureRound(evTs);
      rb.status = ev.aborted === true ? 'interrupted' : 'completed';
      rb.endedAt = evTs ?? rb.endedAt;
      if (rb.status === 'completed') concludeWithLastCommentary(rb);
      continue;
    }

    if (evType === 'error' || ev.error) {
      addError(String(ev.message || ev.error || 'Worker error'), evTs);
    }
  }

  flushText();
  flushActions();
  for (let i = 0; i < builders.length - 1; i++) {
    builders[i].status ??= inferStatus(builders[i + 1], builders[i], provider);
  }

  return {
    workerId,
    entries,
    rounds: builders.map((rb) => finalizeRound(rb, fileMap)),
    producedFiles: [...fileMap.values()],
    metrics,
    eventCount,
    ...(window.truncated && { truncated: true }),
  };
}
