import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseWorkerTranscript } from '../../core/server/workers/transcript.js';
import type { TranscriptRound, TranscriptSegment, WorkerProvider } from '../../core/server/types.js';
import { I18nProvider, SUPPORTED_LOCALES, translate, type SupportedLocale } from '../../ui/i18n/index.js';
import type { HandoffRecord, WorkerRunMeta } from '../../ui/types.js';
import {
  formatDuration,
  handoffRoundAt,
  processingStartedAt,
  roundDurationMs,
  replyState,
  splitReply,
} from '../../ui/utils/session-view.js';
import {
  canonicalWorkerRole,
  stripDuplicatedRolePrefix,
  workerRoleLabelKey,
} from '../../ui/utils/worker-roles.js';

// The conversation component pulls in SVG brand icons, which only Vite can load.
register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function load(url, context, next) {
      if (url.endsWith('.svg')) return { format: 'module', shortCircuit: true, source: 'export default "icon.svg"' };
      return next(url, context);
    }`)
);
const { SessionConversation } = await import('../../ui/components/AgentSessionTab.js');
const { TaskSessionRow } = await import('../../ui/components/TasksTab.js');

let tmp: string;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-conv-'));
});
after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 27, 8, 0, seconds)).toISOString();
const event = (seconds: number, body: Record<string, unknown>) => JSON.stringify({ ts: at(seconds), ...body });
const out = (seconds: number, raw: unknown, stream: 'stdout' | 'stderr' = 'stdout') =>
  event(seconds, { stream, raw: typeof raw === 'string' ? raw : JSON.stringify(raw) });
const brief = (seconds: number, text = 'Ship it') => event(seconds, { type: 'orchestrator_brief', text });

let fileNo = 0;
function parse(lines: string[], provider: WorkerProvider) {
  const file = path.join(tmp, `events-${++fileNo}.jsonl`);
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
  // Produced files under os.tmpdir() are ignored, so the worktree lives elsewhere.
  return parseWorkerTranscript('wrk_conv', file, '/srv/agy/wrk_conv', null, provider);
}

/** Compact view of a reply: `activity(thinking,Read) | commentary:… | conclusion:…`. */
function shape(segments: TranscriptSegment[]): string {
  return segments
    .map((s) =>
      s.kind === 'activity'
        ? `activity(${s.steps.map((x) => (x.kind === 'thinking' ? 'thinking' : x.action.toolName)).join(',')})`
        : `${s.kind}:${s.text}`
    )
    .join(' | ');
}

const EXPECTED =
  'activity(thinking,Read) | commentary:Found the cause. | activity(Edit,Execute) | conclusion:All fixed.';

// Each CLI narrates the same turn in its own wire format.
const TRANSCRIPTS: Record<'droid' | 'codex' | 'claude' | 'pi', string[]> = {
  droid: [
    brief(0),
    out(1, { type: 'reasoning', text: 'Look first.' }),
    out(2, { type: 'tool_call', id: 't1', toolName: 'Read', parameters: { file_path: '/srv/agy/wrk_conv/a.ts' } }),
    out(3, { type: 'tool_result', id: 't1', isError: false, value: 'ok' }),
    out(4, { type: 'message', role: 'assistant', text: 'Found the cause.' }),
    out(5, { type: 'tool_call', id: 't2', toolName: 'Edit', parameters: { file_path: '/srv/agy/wrk_conv/a.ts' } }),
    out(6, { type: 'tool_call', id: 't3', toolName: 'Execute', parameters: { command: 'pnpm test' } }),
    out(7, { type: 'message', role: 'assistant', text: 'All fixed.' }),
    out(8, { type: 'completion', finalText: 'All fixed.', durationMs: 9000 }),
  ],
  codex: [
    brief(0),
    out(1, { type: 'thread.started', thread_id: 'th_1' }),
    out(1, { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'Look first.' } }),
    out(2, { type: 'item.completed', item: { id: 'item_1', type: 'mcp_tool_call', tool: 'Read', arguments: {} } }),
    out(4, { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'Found the cause.' } }),
    out(5, {
      type: 'item.completed',
      item: { id: 'item_3', type: 'file_change', changes: [{ path: '/srv/agy/wrk_conv/a.ts', kind: 'update' }] },
    }),
    out(6, { type: 'item.started', item: { id: 'item_4', type: 'command_execution', command: 'pnpm test' } }),
    out(7, {
      type: 'item.completed',
      item: { id: 'item_4', type: 'command_execution', command: 'pnpm test', exit_code: 1, aggregated_output: 'red' },
    }),
    out(8, { type: 'item.completed', item: { id: 'item_5', type: 'agent_message', text: 'All fixed.' } }),
    out(9, { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }),
  ],
  claude: [
    brief(0),
    out(1, { type: 'system', subtype: 'init', session_id: 's1' }),
    out(2, {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Look first.' },
          { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/srv/agy/wrk_conv/a.ts' } },
        ],
      },
    }),
    out(3, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } }),
    out(4, { type: 'assistant', message: { content: [{ type: 'text', text: 'Found the cause.' }] } }),
    out(5, {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'tu2', name: 'Edit', input: { file_path: '/srv/agy/wrk_conv/a.ts' } },
          { type: 'tool_use', id: 'tu3', name: 'Bash', input: { command: 'pnpm test' } },
        ],
      },
    }),
    out(7, { type: 'assistant', message: { content: [{ type: 'text', text: 'All fixed.' }] } }),
    out(8, { type: 'result', subtype: 'success', result: 'All fixed.', duration_ms: 9000, num_turns: 3 }),
  ],
  pi: [
    brief(0),
    out(1, { type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Look.' }] } }),
    out(2, { type: 'tool_execution_start', toolCallId: 'p1', toolName: 'read', args: { path: 'a.ts' } }),
    out(3, { type: 'tool_execution_end', toolCallId: 'p1', result: { content: [{ type: 'text', text: 'ok' }] } }),
    out(4, { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Found the cause.' }] } }),
    out(5, { type: 'tool_execution_start', toolCallId: 'p2', toolName: 'edit', args: { path: 'a.ts' } }),
    out(6, { type: 'tool_execution_start', toolCallId: 'p3', toolName: 'bash', args: { command: 'pnpm test' } }),
    out(7, { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'All fixed.' }] } }),
    out(8, { type: 'agent_settled', aborted: false }),
  ],
};

describe('transcript segments per CLI', () => {
  for (const [provider, lines] of Object.entries(TRANSCRIPTS)) {
    it(`orders thinking, tools, commentary and conclusion for ${provider}`, () => {
      const { rounds } = parse(lines, provider as WorkerProvider);
      assert.equal(rounds.length, 1);
      const normalized = shape(rounds[0].segments)
        .replace(/\b(read)\b/g, 'Read')
        .replace(/\b(edit)\b/g, 'Edit')
        .replace(/\b(bash|Bash)\b/g, 'Execute');
      assert.equal(normalized, EXPECTED);
      assert.equal(rounds[0].status, 'completed');
      assert.ok((rounds[0].durationMs ?? 0) >= 8000);
    });
  }

  it('keeps one codex action per item and records its failure output', () => {
    const { rounds } = parse(TRANSCRIPTS.codex, 'codex');
    const actions = rounds[0].segments.flatMap((s) =>
      s.kind === 'activity' ? s.steps.flatMap((x) => (x.kind === 'action' ? [x.action] : [])) : []
    );
    assert.equal(actions.length, 3);
    assert.equal(actions[2].isError, true);
    assert.equal(actions[2].outputPreview, 'red');
    assert.deepEqual(rounds[0].producedFiles.map((f) => f.relativePath), ['a.ts']);
  });

  it('reads pi --print plain text as the reply and ignores stderr noise', () => {
    const { rounds } = parse(
      [brief(0), out(1, 'Fixed the bug.'), out(1, 'debug: retrying', 'stderr'), out(2, '- tests pass')],
      'pi'
    );
    assert.equal(shape(rounds[0].segments), 'commentary:Fixed the bug.\n- tests pass');
    assert.equal(splitReply(rounds[0].segments, 'completed').conclusion, 'Fixed the bug.\n- tests pass');
    assert.equal(splitReply(rounds[0].segments, 'running').conclusion, '');

    const later = parse(
      [brief(0), out(1, 'Done.'), event(2, { type: 'error', message: 'CLI not found' })],
      'pi'
    );
    assert.equal(splitReply(later.rounds[0].segments, 'completed').conclusion, 'Done.');
  });

  it('gives a native antigravity run its brief and leaves the reply to the Handoff', () => {
    const { rounds } = parse(
      [brief(0, 'Native task'), event(1, { type: 'native_brief_ready', provider: 'antigravity' })],
      'antigravity'
    );
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0].prompt.text, 'Native task');
    assert.deepEqual(rounds[0].segments, []);

    const old = parse([event(1, { type: 'native_brief_ready', provider: 'antigravity' })], 'antigravity');
    assert.equal(old.rounds.length, 1);
    assert.equal(old.rounds[0].prompt.text, '');
  });
});

const STEERED = [
  brief(0, 'Original task'),
  out(5, { type: 'tool_call', id: 'a', toolName: 'Execute', parameters: { command: 'sleep 60' } }),
  event(30, { type: 'user_steer', text: 'Stop, do the other thing' }),
  out(31, { type: 'message', role: 'assistant', text: 'Switching.' }),
  out(40, { type: 'completion', finalText: 'Did the other thing.' }),
  event(50, { type: 'orchestrator_rework', text: 'Add tests' }),
  out(51, { type: 'tool_call', id: 'b', toolName: 'Execute', parameters: { command: 'pnpm test' } }),
  event(60, { type: 'auto_retry', attempt: 1, limit: 2, reason: 'process_error' }),
  event(61, { type: 'orchestrator_rework', text: 'The previous attempt failed. Retry.' }),
  out(62, { type: 'message', role: 'user', text: 'The previous attempt failed. Retry.' }),
  out(63, { type: 'message', role: 'assistant', text: 'Retrying now.' }),
  event(70, { type: 'interrupted' }),
];

describe('Antigravity CLI transcript', () => {
  const step = (seconds: number, step_index: number, body: Record<string, unknown>) =>
    out(seconds, { event: 'step_update', step_update: { step_index, state: 'DONE', ...body } });

  it('joins the pieces of a reply and shows each tool once', () => {
    const tool = (state: string, output?: string) => ({
      state, step_type: 'tool', tool_name: 'run_command',
      tool_info: { parameters: { CommandLine: 'cat a.txt' }, ...(output && { output }) },
    });
    const { rounds, metrics } = parse([
      brief(0),
      step(1, 1, { ...tool('ACTIVE') }),
      step(2, 1, { ...tool('DONE', 'Command exited with code 1.') }),
      step(3, 2, { state: 'ACTIVE', step_type: 'agent_response', text_delta: 'DO' }),
      step(4, 2, { step_type: 'agent_response', text_delta: 'NE\n' }),
      out(5, { event: 'result', result: { status: 'SUCCESS', response: 'DONE\n', duration_seconds: 4.5, num_turns: 1 } }),
    ], 'antigravity');
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0].status, 'completed');
    assert.deepEqual(rounds[0].segments.map((s) => (s.kind === 'activity' ? s.steps.length : [s.kind, s.text])), [
      1, ['conclusion', 'DONE'],
    ]);
    assert.equal(metrics?.durationMs, 4500);
  });

  it('marks a run that ended with an error as failed', () => {
    const { rounds } = parse([
      brief(0), out(1, { event: 'result', result: { status: 'ERROR', response: '', error: 'No quota' } }),
    ], 'antigravity');
    assert.equal(rounds[0].status, 'failed');
  });
});

describe('multi-round conversations', () => {
  it('keeps each prompt’s host through steering and retry merging without tagging user or legacy messages', () => {
    const { rounds, entries } = parse([
      event(0, { type: 'orchestrator_brief', text: 'first', host: 'claude-code' }),
      event(1, { type: 'user_steer', text: 'redirect', host: 'claude-code' }),
      event(2, { type: 'orchestrator_steer', text: 'next', host: 'antigravity' }),
      event(3, { type: 'auto_retry', attempt: 1, limit: 1 }),
      event(4, { type: 'orchestrator_rework', text: 'retry', host: 'claude-code' }),
      event(5, { type: 'orchestrator_rework', text: 'legacy' }),
      event(6, { type: 'orchestrator_rework', text: 'again', host: 'codex' }),
      event(7, { type: 'orchestrator_steer', text: 'unknown', host: 'other' }),
      event(8, { type: 'user_followup', text: 'finish', host: 'antigravity' }),
    ], 'codex');
    assert.deepEqual(rounds.map(({ prompt }) => [prompt.text, prompt.host]), [
      ['first', 'claude-code'], ['redirect', undefined], ['next', 'antigravity'], ['retry', 'claude-code'],
      ['legacy', undefined], ['again', 'codex'], ['unknown', undefined], ['finish', undefined],
    ]);
    assert.equal(rounds[3].prompt.kind, 'auto_retry');
    assert.deepEqual(entries.filter(e => e.type === 'orchestrator_brief').map(e => e.host),
      ['claude-code', 'antigravity', undefined, 'codex', undefined]);
    for (const e of entries.filter(e => e.type === 'user_followup')) assert.ok(!('host' in e));
  });

  it('separates steering, rework and automatic retries', () => {
    const { rounds } = parse(STEERED, 'droid');
    assert.deepEqual(
      rounds.map((r) => [r.prompt.kind, r.status, r.durationMs]),
      [
        ['orchestrator', 'interrupted', 5000],
        ['user', 'completed', 10000],
        ['orchestrator', 'failed', 1000],
        ['auto_retry', 'interrupted', 10000],
      ]
    );
    assert.equal(rounds[0].prompt.isSteer, undefined);
    assert.equal(rounds[1].prompt.isSteer, true);
    assert.deepEqual([rounds[3].prompt.attempt, rounds[3].prompt.limit], [1, 2]);
    assert.equal(shape(rounds[3].segments), 'commentary:Retrying now.');
  });

  it('keeps the processing start across both steer types and resets it for a new run', () => {
    const lines = [
      brief(0),
      event(30, { type: 'user_steer', text: 'redirect' }),
      event(60, { type: 'orchestrator_steer', text: 'another direction' }),
      event(80, { type: 'user_followup', text: 'new question' }),
      event(90, { type: 'orchestrator_rework', text: 'fix this' }),
      event(100, { type: 'auto_retry', attempt: 1, limit: 2, reason: 'process_error' }),
      event(105, { type: 'user_steer', text: 'retry redirect' }),
    ];
    const createdAt = at(-10);
    for (const [i, start] of [0, 0, 0, 80, 90, 100, 100].entries()) {
      const { rounds } = parse(lines.slice(0, i + 1), 'droid');
      assert.equal(processingStartedAt(rounds, createdAt), at(start));
      assert.equal(processingStartedAt(structuredClone(rounds), createdAt), at(start));
    }
    const { rounds } = parse(STEERED, 'droid');
    assert.equal(roundDurationMs(rounds[0], 'interrupted', false, { createdAt }, Date.now()), 5000);
    assert.equal(processingStartedAt([], createdAt), createdAt);
    assert.equal(processingStartedAt([rounds[1]], createdAt), createdAt);
    for (const ts of [undefined, 'invalid']) {
      const missing = { ...rounds[0], prompt: { ...rounds[0].prompt, ts } };
      assert.equal(processingStartedAt([rounds[0], missing, rounds[1]], createdAt), createdAt);
    }
  });

  it('keeps the unfinished text of an interrupted turn out of the conclusion', () => {
    const { rounds } = parse(STEERED, 'droid');
    const split = splitReply(rounds[3].segments, 'interrupted');
    assert.equal(split.conclusion, '');
    assert.equal(split.process.length, 1);
  });

  it('lets the worker status decide only the last round', () => {
    const rounds = parse(STEERED, 'droid').rounds as TranscriptRound[];
    assert.equal(replyState(rounds[0], false, 'running'), 'interrupted');
    assert.equal(replyState(rounds[1], false, 'running'), 'completed');
    assert.equal(replyState(rounds[3], true, 'running'), 'running');
    assert.equal(replyState(rounds[3], true, 'failed'), 'failed');
  });

  it('attaches the Handoff to the round that wrote it', () => {
    const { rounds } = parse(STEERED, 'droid');
    assert.equal(handoffRoundAt(rounds, handoff(at(45))), 1);
    assert.equal(handoffRoundAt(rounds, handoff(at(90))), 3);
    assert.equal(handoffRoundAt(rounds, null), -1);
  });

  it('formats durations', () => {
    assert.deepEqual([4_200, 65_000, 3_720_000].map(formatDuration), ['4s', '1m 5s', '1h 2m']);
  });
});

function handoff(timestamp: string): HandoffRecord {
  return {
    workerId: 'wrk_conv',
    taskId: 'TASK-1',
    timestamp,
    successState: 'success',
    returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'x',
      whatWasLeftUndone: '',
      verification: { commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'green' }] },
      discoveredIssues: [],
      salientSummary: 'Handoff summary.',
    },
  };
}

function worker(status: WorkerRunMeta['status'], provider: WorkerProvider = 'droid'): WorkerRunMeta {
  return {
    workerId: 'wrk_conv',
    taskId: 'TASK-1',
    title: 'Conversation',
    role: 'implementation',
    provider,
    model: 'm',
    reasoningEffort: 'high',
    status,
    orchestratorNotified: false,
    createdAt: at(0),
  };
}

function render(
  rounds: TranscriptRound[],
  meta: WorkerRunMeta,
  record: HandoffRecord | null = null,
  locale: SupportedLocale = 'zh-CN'
): string {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(I18nProvider, {
      rawLocale: locale,
      children: createElement(SessionConversation, {
        rounds,
        worker: meta,
        handoff: record,
        onOpenFile: noop,
        onOpenExternal: noop,
        onJumpToTask: noop,
      }),
    })
  );
}

describe('conversation view', () => {
  const localTime = (minute: number) => new Date(2026, 11, 27, 16, minute).toISOString();

  it('places each terminal reply time between the role and any checks, using local HH:mm', () => {
    const { rounds } = parse(STEERED, 'droid');
    const history = rounds.map((round, i) => ({
      ...round,
      prompt: { ...round.prompt, ts: localTime(i * 10) },
      endedAt: localTime(i * 10 + 2),
    }));
    const html = render(history, worker('interrupted'), handoff(localTime(13)), 'en');
    assert.match(html, /ws-role-orchestrator"[^>]*>[^<]+<\/span><time class="ws-msg-time">16:00<\/time>/);
    assert.match(html, /ws-role-user"[^>]*>[^<]+<\/span><time class="ws-msg-time">16:10<\/time>/);
    const replies = [...html.matchAll(/ws-role-implementation"[^>]*>[^<]+<\/span><time class="ws-msg-time">([^<]+)<\/time>/g)];
    assert.deepEqual(replies.map(m => m[1]), ['16:02', '16:12', '16:22', '16:32']);
    assert.match(html, /16:12<\/time><button [^>]*ws-receipt-pill/);
  });

  it('uses the last valid reply event when endedAt is absent or invalid', () => {
    const [round] = parse(TRANSCRIPTS.droid, 'droid').rounds;
    round.endedAt = 'invalid';
    round.segments = [
      { kind: 'activity', ts: localTime(1), steps: [
        { kind: 'thinking', text: 'Thinking', ts: localTime(1) },
        { kind: 'thinking', text: 'Checking', ts: localTime(2) },
      ] },
      { kind: 'error', text: 'Failed', ts: 'invalid' },
    ];
    assert.match(render([round], worker('failed')), />16:02<\/time>/);
    round.endedAt = undefined;
    round.segments.push({ kind: 'conclusion', text: 'Done', ts: localTime(3) });
    assert.match(render([round], worker('completed')), />16:03<\/time>/);
  });

  it('omits live and undated reply times without borrowing prompt or worker timestamps', () => {
    const [round] = parse(TRANSCRIPTS.droid, 'droid').rounds;
    for (const status of ['running', 'pending', 'completed', 'failed', 'interrupted'] as const) {
      const live = status === 'running' || status === 'pending';
      const undated: TranscriptRound = {
        ...round, endedAt: 'bad', segments: [{ kind: 'conclusion', text: 'Done', ts: 'bad' }],
      };
      const html = render([live ? round : undated], { ...worker(status), finishedAt: localTime(5) });
      assert.match(html, /class="ws-reply-head"/);
      assert.equal(html.match(/class="ws-msg-time"/g)?.length, 1, html);
      assert.doesNotMatch(html, /Invalid Date|NaN/);
    }
  });

  it('interleaves folded tool rows with commentary while running', () => {
    const { rounds } = parse(TRANSCRIPTS.droid.slice(0, -2), 'droid');
    const html = render(rounds, worker('running'), handoff(at(20)));
    const thinkingRead = html.indexOf('思考 · 读取 1 个文件');
    const commentary = html.indexOf('Found the cause.');
    const editRun = html.indexOf('运行 1 条命令 · 编辑 1 处');
    assert.ok(thinkingRead >= 0 && commentary > thinkingRead && editRun > commentary, html);
    assert.ok(!html.includes('用时'));
    assert.ok(!html.includes('Handoff summary.'));
    assert.ok(!html.includes('ws-file-card'));
  });

  it('folds the whole process into one line once the worker finishes', () => {
    const { rounds } = parse(TRANSCRIPTS.droid, 'droid');
    const html = render(rounds, worker('completed'), handoff(at(20)));
    assert.ok(html.includes('用时 9s · 3 项操作'), html);
    assert.ok(html.includes('All fixed.'));
    assert.ok(html.includes('成功 · 1 项检查'));
    assert.ok(html.includes('ws-file-card'));
    assert.ok(!html.includes('Found the cause.'));
    assert.ok(!html.includes('读取 1 个文件'));
  });

  it('shows interrupted turns as a single line', () => {
    const { rounds } = parse(STEERED, 'droid');
    const html = render(rounds, worker('interrupted'));
    assert.ok(html.includes('已中断 · 用时 5s'), html);
    assert.ok(html.includes('已中断 · 用时 10s'));
    assert.ok(!html.includes('Retrying now.'));
  });

  it('localizes the orchestrator chip and tooltip in every session header', () => {
    const { rounds } = parse([brief(0)], 'codex');
    for (const locale of SUPPORTED_LOCALES) {
      const html = render(rounds, worker('running', 'codex'), null, locale);
      const name = translate(locale, 'settings.roles.orchestrator');
      assert.ok(html.includes(`class="ws-role-chip ws-role-orchestrator" title="${name}">${name}</span>`));
    }
  });

  it('tells the Orchestrator, the user and automatic retries apart', () => {
    const { rounds } = parse(STEERED, 'droid');
    const html = render(rounds, worker('running'));
    assert.equal(html.split('class="ws-msg ws-msg-orchestrator"').length - 1, 2);
    assert.equal(html.split('class="ws-msg ws-msg-user"').length - 1, 1);
    assert.ok(html.includes('>协调者<'));
    assert.ok(html.includes(`>${translate('zh-CN', 'session.you')}<`));
    assert.match(html, /<div class="ws-system-line">自动重试 1\/2 · /);
    assert.ok(!html.includes('The previous attempt failed'));
    assert.ok(!/第 \d+ 轮|收到自|ws-receipt-docked/.test(html));
  });

  it('falls back to the Handoff summary when the CLI streamed no answer', () => {
    const { rounds } = parse([brief(0)], 'antigravity');
    const html = render(rounds, worker('completed', 'antigravity'), handoff(at(20)), 'en');
    assert.ok(html.includes('Handoff summary.'));
    assert.ok(html.includes('Success · 1 check'));
  });

  it('surfaces the failure reason when a failed turn has no answer', () => {
    const { rounds } = parse([brief(0)], 'codex');
    const html = render(rounds, { ...worker('failed', 'codex'), failureReason: 'process_error' });
    assert.ok(html.includes('process_error'));
  });

  it('renders prompts without bubble chrome and labels replies with the canonical role', () => {
    const { rounds } = parse(TRANSCRIPTS.droid, 'droid');
    const html = render(rounds, worker('completed'), handoff(at(20)), 'zh-CN');
    // Role label comes from the Settings role dictionary (实现), not session.role.worker.
    assert.ok(html.includes('>实现<'), html);
    // Frameless editorial flow: orchestrator/user prompts carry no bubble surface styles.
    const styles = fs.readFileSync(path.join(import.meta.dirname, '../../ui/styles.css'), 'utf8');
    const msgRule = /\.ws-msg\s*\{[^}]*\}/.exec(styles)?.[0] ?? '';
    assert.ok(!/border-radius|background/.test(msgRule), msgRule);
    assert.ok(!/\.ws-msg-orchestrator\s*\{/.test(styles), 'orchestrator bubble rule should be gone');
    assert.ok(!/\.ws-msg-user\s*\{/.test(styles), 'user bubble rule should be gone');
  });

  it('spaces each prompt and reply as a round, including retries, without dividing lines', () => {
    const { rounds } = parse(STEERED, 'droid');
    const html = render(rounds, worker('running'));
    assert.equal(html.match(/class="ws-round"/g)?.length, rounds.length);
    assert.match(html, /class="ws-round"><div class="ws-system-line">[^<]+<\/div><div class="ws-reply">/);
    assert.match(html, /class="ws-role-chip ws-role-orchestrator"/);
    assert.match(html, /class="ws-role-chip ws-role-implementation"/);
    const styles = fs.readFileSync(path.join(import.meta.dirname, '../../ui/styles.css'), 'utf8');
    assert.doesNotMatch(styles, /\.ws-(?:flow|round|msg|reply|reply-summary|system-line)\s*\{[^}]*border(?:-top|-bottom)?:/);
  });

  it('preserves single line breaks and separates prompt paragraphs while rendering emphasis', () => {
    const { rounds } = parse([brief(0, 'First\n**literal**\n\nSecond')], 'droid');
    const html = render(rounds, worker('running'));
    assert.ok(html.includes('<p class="ws-md-p">First<br/><strong>literal</strong></p><p class="ws-md-p">Second</p>'), html);
    assert.doesNotMatch(html, /\*\*/);
  });

  it('keeps unmatched ticks local to a paragraph and preserves Windows paths in prompts and unfinished items', () => {
    const text = '*保留* \\`TASK-74\\` 和 `未闭合\n\n路径 `C:\\dir\\` 后接 `ok`';
    const { rounds } = parse([brief(0, text)], 'droid');
    const receipt = handoff(at(20));
    receipt.handoff.whatWasLeftUndone = text;
    const html = render(rounds, worker('completed'), receipt);
    const expected = '<p class="ws-md-p"><em>保留</em> \\`TASK-74\\` 和 `未闭合</p><p class="ws-md-p">路径 ' +
      '<code class="ws-inline-code">C:\\dir\\</code> 后接 <code class="ws-inline-code">ok</code></p>';
    assert.equal(html.split(expected).length - 1, 2, html);
  });

  it('keeps the clamped five-line collapse for long orchestrator briefs', () => {
    const longBrief = Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`).join('\n');
    const { rounds } = parse([brief(0, longBrief)], 'droid');
    const html = render(rounds, worker('running'));
    assert.ok(html.includes('ws-msg-body clamped'), html);
    assert.ok(html.includes(translate('zh-CN', 'session.expand')));
  });

  it('maps every worker role onto the four canonical Settings labels', () => {
    assert.equal(canonicalWorkerRole('research'), 'research');
    assert.equal(canonicalWorkerRole('implementation'), 'implementation');
    assert.equal(canonicalWorkerRole('review'), 'review');
    assert.equal(canonicalWorkerRole('verification'), 'verification');
    // Historical default and missing roles display as implementation.
    assert.equal(canonicalWorkerRole('default'), 'implementation');
    assert.equal(canonicalWorkerRole(undefined), 'implementation');
    assert.equal(workerRoleLabelKey('default'), 'settings.roles.implementation');
    assert.equal(workerRoleLabelKey('review'), 'settings.roles.review');
  });

  it('shows the translated role name in the reply header across locales', () => {
    const { rounds } = parse(TRANSCRIPTS.droid, 'droid');
    const meta = { ...worker('completed'), role: 'review' as const };
    const zh = render(rounds, meta, handoff(at(20)), 'zh-CN');
    assert.ok(zh.includes(`>${translate('zh-CN', 'settings.roles.review')}<`));
    const en = render(rounds, meta, handoff(at(20)), 'en');
    assert.ok(en.includes('>Review<'));
    assert.ok(!en.includes('>Reviewer<'));
    const impl = render(rounds, { ...worker('completed'), role: 'default' }, handoff(at(20)), 'en');
    assert.ok(impl.includes('>Implementation<'));
  });

  it('strips duplicated legacy review prefixes from titles', () => {
    assert.equal(stripDuplicatedRolePrefix('审查 TASK-61'), 'TASK-61');
    assert.equal(stripDuplicatedRolePrefix('審查 TASK-61'), 'TASK-61');
    assert.equal(stripDuplicatedRolePrefix('Review TASK-61'), 'TASK-61');
    assert.equal(stripDuplicatedRolePrefix('review 检查会话'), '检查会话');
    assert.equal(stripDuplicatedRolePrefix('TASK-61 会话统一'), 'TASK-61 会话统一');
    assert.equal(stripDuplicatedRolePrefix('审查'), '审查');
    assert.equal(stripDuplicatedRolePrefix('实现 TASK-62'), '实现 TASK-62');
  });

  it('records the brief and the interruption of a native run', async () => {
    const { WorkstreamStore } = await import('../../core/server/storage.js');
    const { WorkerRunner } = await import('../../core/server/workers/runner.js');
    const store = new WorkstreamStore({
      workspaceRoot: path.join(tmp, 'ws'),
      pluginDataDir: path.join(tmp, 'data'),
    });
    store.initializeProject('conversation');
    const task = store.createTask({ title: 'native', status: 'todo' });
    const runner = new WorkerRunner(store);
    const meta = await runner.spawnWorker({
      taskId: task.id,
      title: 'native',
      prompt: 'Native brief',
      provider: 'antigravity',
      role: 'research',
    });
    runner.interruptWorker(meta.workerId);
    const { rounds } = parseWorkerTranscript(
      meta.workerId,
      path.join(store.workerRunDir(meta.workerId), 'events.jsonl'),
      null,
      null,
      'antigravity'
    );
    assert.equal(rounds.length, 1);
    assert.ok(rounds[0].prompt.text.includes('Native brief'));
    assert.equal(rounds[0].status, 'interrupted');
  });
});

describe('expanded task sessions', () => {
  it('renders the CLI, localized role chip and deduplicated title in order', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const role of ['default', 'implementation', 'research', 'review', 'verification'] as const) {
        const meta = { ...worker('waiting', 'codex'), role, title: role === 'review' ? '審查 TASK-67' : 'TASK-67' };
        const html = renderToStaticMarkup(
          createElement(I18nProvider, {
            rawLocale: locale,
            children: createElement(TaskSessionRow, { worker: meta, onOpen: () => {} }),
          })
        );
        const kind = role === 'default' ? 'implementation' : role;
        const logo = html.indexOf('ws-brand-outer');
        const chip = html.indexOf(`class="ws-role-chip ws-role-${kind}"`);
        const title = html.indexOf('class="ws-agent-title"');
        assert.ok(logo >= 0 && logo < chip && chip < title, html);
        assert.ok(html.includes(`>${translate(locale, `settings.roles.${kind}`)}<`), html);
        assert.ok(html.includes('>TASK-67</span>'), html);
        assert.ok(html.includes('ws-corner-dot waiting'), html);
      }
    }
  });
});

// Set CHROME_BIN to run the layout regression with an isolated headless profile.
const chrome = process.env.CHROME_BIN;
if (chrome) it('measures collapsed message gaps and isolates clipped table links until expanded', async () => {
  const { build } = await import('vite');
  const { execFileSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const entry = path.resolve(import.meta.dirname, 'table-probe.tsx');
  const source = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { I18nProvider } from '../../ui/i18n';
    import { SessionConversation } from '../../ui/components/AgentSessionTab';
    const row = cells => '|' + cells.join('|') + '|';
    const table = (rows, cols) => [
      row(Array(cols).fill('列')), row(Array(cols).fill('---')),
      ...Array(rows).fill(row([...Array(cols - 1).fill('字'), '[末](https://example.org)']))
    ].join('\\n');
    const paragraphs = Array(6).fill('Paragraph').join('\\n\\n');
    const list = Array(6).fill('- Item').join('\\n');
    const rounds = [table(14, 2), table(1, 16), paragraphs, list].map((text, index) => ({
      index, prompt: { kind: 'orchestrator', text }, durationMs: 1000,
      segments: [{ kind: 'commentary', text: 'Done' }], producedFiles: []
    }));
    const root = createRoot(document.getElementById('root'));
    flushSync(() => root.render(<I18nProvider rawLocale="zh-CN">
      <SessionConversation rounds={rounds} worker={${JSON.stringify(worker('completed'))}}
        handoff={null} onOpenExternal={() => {}} />
    </I18nProvider>));
    const snapshots = [...document.querySelectorAll('.ws-msg-body')].map(body => {
      const button = body.nextElementSibling;
      const round = body.closest('.ws-round');
      const box = node => node.getBoundingClientRect();
      const gap = (first, second) => box(second).top - box(first).bottom;
      if (body.querySelector('li, p')) {
        const fifth = body.querySelectorAll('li, p')[4];
        const reply = round.querySelector('.ws-reply-head');
        return [
          gap(body.previousElementSibling, body), gap(fifth, button), gap(button, reply),
          gap(reply, round.querySelector('.ws-session-row-summary')),
          gap(round.previousElementSibling.querySelector('.ws-conclusion'), body.previousElementSibling),
        ];
      }
      const link = [...body.querySelectorAll('a')].at(-1);
      const snapshot = () => {
        link.focus();
        return [body.clientHeight, body.scrollHeight, body.scrollLeft, document.activeElement === link,
          button?.ariaExpanded, body.classList.contains('faded')];
      };
      const closed = snapshot();
      flushSync(() => button?.click());
      const open = snapshot();
      // Native focus may reveal the last column. Hide it again before closing.
      body.querySelector('.ws-md-table-wrap').scrollLeft = 0;
      flushSync(() => button?.click());
      return [closed, open, snapshot()];
    });
    document.body.textContent = JSON.stringify(snapshots);
  `;
  const output = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'table-probe', resolveId: id => id === entry ? id : null, load: id => id === entry ? source : null }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'TableProbe' } },
  });
  assert.ok(Array.isArray(output));
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../ui/styles.css'), path.join(tmp, 'styles.css'));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="styles.css">' +
    '<div id="root" style="width:234px"></div><script src="probe.js"></script>');
  const html = execFileSync(chrome, [
    '--headless=new', '--no-first-run', '--disable-background-networking',
    '--user-data-dir=' + path.join(tmp, 'chrome'), '--dump-dom', pathToFileURL(page).href,
  ], { encoding: 'utf8', timeout: 20000, stdio: 'pipe' });
  const result = /<body>(\[.*?\])<\/body>/.exec(html);
  assert.ok(result, html.slice(0, 500));
  const [long, wide, paragraphs, list] = JSON.parse(result[1]);
  for (const gaps of [paragraphs, list]) {
    assert.deepEqual(gaps, [4, 4, 14, 4, 14]);
  }
  for (const [closed, open, collapsed] of [long, wide]) {
    assert.deepEqual(closed.slice(2, 5), [0, false, 'false']);
    assert.deepEqual(open.slice(2), [0, true, 'true', false]);
    assert.equal(open[0], open[1]);
    assert.deepEqual(collapsed, closed);
  }
  assert.equal(long[0][0], 105);
  assert.ok(long[0][1] > 105 && long[0][5]);
  assert.ok(wide[0][1] < 105);
});

describe('session typography and reading width', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, '../../ui/styles.css'), 'utf8');

  // Collect declarations for an exact selector, including grouped rules.
  function declarations(selector: string) {
    const values = new Map<string, string>();
    for (const [, selectors, body] of css.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selectors.trim().split(/\s*,\s*/).includes(selector)) continue;
      for (const [, key, value] of body.matchAll(/([\w-]+):\s*([^;]+);/g)) values.set(key, value.trim());
    }
    return values;
  }

  it('prefers the host sans font with a system fallback and keeps the monospace stack independent', () => {
    const root = declarations(':root');
    assert.equal(root.get('--ws-sans'),
      'var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif)');
    assert.equal(root.get('--ws-mono'), 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace');
    const body = declarations('body');
    assert.equal(body.get('font-family'), 'var(--ws-sans)');
    assert.equal(body.get('-webkit-font-smoothing'), 'antialiased');
    assert.equal(body.get('text-rendering'), 'optimizeLegibility');
    assert.equal(declarations('code').get('font-family'), 'var(--ws-mono)');
  });

  it('keeps 4px inside messages and 14px both within and between rounds', () => {
    for (const selector of ['.ws-msg', '.ws-reply']) {
      const message = declarations(selector);
      assert.equal(message.get('gap'), '4px');
      assert.equal(message.get('padding'), '0 2px');
    }
    assert.equal(declarations('.ws-msg-body').has('margin-top'), false);
    assert.equal(declarations('.ws-msg-toggle').get('padding'), '0');
    assert.equal(declarations('.ws-session-row-head').get('padding'), '0 4px');
    assert.equal(declarations('.ws-round').get('gap'), '14px');
    assert.equal(declarations('.ws-flow').get('gap'), '14px');
  });

  it('shares prose metrics across prompts, commentary and conclusions with quieter disclosures', () => {
    for (const selector of ['.ws-msg-body', '.ws-md']) {
      const prose = declarations(selector);
      assert.equal(prose.get('font-size'), 'var(--text-title-size)');
      assert.equal(prose.get('font-weight'), 'var(--weight-medium)');
      assert.equal(prose.get('line-height'), '21px');
    }
    assert.equal(declarations('.ws-commentary .ws-md').has('font-size'), false);
    const time = declarations('.ws-msg-time');
    assert.equal(time.get('font-size'), 'var(--text-meta-size)');
    assert.equal(time.get('color'), 'var(--text-tertiary)');
    assert.equal(time.get('font-variant-numeric'), 'tabular-nums');
    for (const selector of ['.ws-msg-time', '.ws-session-row-head', '.ws-session-row-label', '.ws-session-row-summary']) {
      assert.equal(declarations(selector).get('font-weight'), 'var(--weight-regular)');
    }
    for (const selector of ['.ws-md strong', '.ws-md-h', '.ws-md strong .ws-inline-code']) {
      assert.equal(declarations(selector).get('font-weight'), 'var(--weight-strong)');
    }
    assert.equal(declarations('.ws-md-p').get('white-space'), 'pre-wrap');
    assert.equal(declarations('.ws-md-p').get('margin'), '10px 0');
    const head = declarations('.ws-session-row-head');
    assert.equal(head.get('font-size'), '12.5px');
    assert.equal(head.get('color'), 'var(--text-secondary)');
  });

  it('distinguishes inline code from wrapping code blocks', () => {
    const code = declarations('.ws-inline-code');
    assert.equal(code.get('font-family'), 'var(--ws-mono)');
    assert.equal(code.get('font-size'), '12.5px');
    assert.equal(code.get('padding'), '1px 3px');
    assert.equal(code.get('font-weight'), 'var(--weight-regular)');
    assert.equal(code.get('background'), 'light-dark(#eef2f6, #282e37)');
    assert.equal(code.get('border-radius'), '4px');
    assert.equal(declarations('.ws-pre').get('white-space'), 'pre-wrap');
  });

  it('limits clamped blocks to five lines and confines wide tables to their own scrollport', () => {
    const clamp = declarations('.ws-msg-body.clamped');
    assert.equal(clamp.get('max-height'), '5lh');
    assert.equal(clamp.get('overflow'), 'hidden');
    assert.equal(declarations('.ws-msg-body').has('max-height'), false);
    const table = declarations('.ws-md-table-wrap');
    assert.equal(table.get('max-width'), '100%');
    assert.equal(table.get('overflow-x'), 'auto');
  });

  it('centers the conversation and composer while using the available sidebar width', () => {
    for (const selector of ['.ws-flow', '.ws-composer-box']) {
      const box = declarations(selector);
      assert.equal(box.get('width'), '100%');
      assert.equal(box.get('max-width'), '760px');
      assert.equal(box.get('margin-inline'), 'auto');
    }
  });

  it('reserves space for the entire floating composer and passes clicks through its margins', () => {
    const wrap = declarations('.ws-composer-wrap');
    assert.equal(wrap.get('position'), 'absolute');
    assert.equal(wrap.get('background'), 'transparent');
    assert.equal(wrap.get('pointer-events'), 'none');
    assert.equal(declarations('.ws-composer').get('border'), '0');
    const card = declarations('.ws-composer-box');
    assert.equal(card.get('pointer-events'), 'auto');
    assert.equal(card.get('border-radius'), '16px');
    assert.equal(card.get('box-shadow'), 'var(--shadow-floating-card)');
    const scroll = declarations('.ws-session-scroll');
    assert.match(scroll.get('--clear')!, /--overlay-h.*\+ 12px/);
    assert.equal(scroll.get('scroll-padding-block-end'), 'var(--clear)');
    assert.match(scroll.get('padding')!, /var\(--clear\)/);
  });

  it('lets the effort anchor grow to the menu width next to short model names', () => {
    const anchor = declarations('.ws-composer-foot .ws-select-wrap:nth-child(2)');
    const menu = declarations('.ws-composer-foot .ws-select-menu.right');
    assert.equal(anchor.get('flex'), '1 0 auto');
    assert.equal(anchor.get('--effort-menu-width'), '110px');
    assert.equal(anchor.get('max-width'), 'var(--effort-menu-width)');
    assert.equal(menu.get('width'), anchor.get('max-width'));
    assert.equal(declarations('.ws-select-menu.right').get('right'), '0');
  });
});
