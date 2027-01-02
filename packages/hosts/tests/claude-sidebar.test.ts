import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import backdrop from '../claude-code/sidebar/backdrop';
import { drawBroken, drawLauncher, drawSidebar, paneRenderer } from '../claude-code/sidebar/draw';
import type { Host, ToolResult } from '../claude-code/sidebar/host';
import { brandSvg, CHECK_SVG, CI_SVG, ICONS } from '../claude-code/sidebar/icons';
import { code, FILL, markdown, ph, px, RAISED, text, type Elements } from '../claude-code/sidebar/kit';
import { Sidebar } from '../claude-code/sidebar/sidebar';
import { SUPPORTED_LOCALES } from '../../ui/i18n/translate';
import type { PendingQuestionSet, TaskRecord, WorkerRunMeta, WorkerTranscript, WorkstreamSnapshot } from '../../ui/types';
import { createFallbackSnapshot } from '../../ui/utils/fallback-snapshot';

const repoRoot = path.resolve(import.meta.dirname, '..');
const ROOT = '/work/app';
const AT = '2026-01-02T03:04:05.000Z';

// ---------------------------------------------------------------- What Claude Code accepts

const BOX = `key hover flexDirection flexGrow flexShrink flexWrap alignItems alignSelf justifyContent gap columnGap rowGap
  width height minWidth padding paddingX paddingY paddingTop paddingBottom paddingLeft paddingRight borderStyle borderColor
  backgroundColor overflow overflowX overflowY display position top bottom left right minHeight marginTop marginBottom marginLeft marginRight blur`;
const PROPS: Record<keyof Elements, string[]> = {
  Client: ['key', 'module', 'width', 'height'],
  Box: BOX.split(/\s+/),
  Text: 'hover color backgroundColor dimColor size weight mono tabular italic underline wrap maxLines'.split(' '),
  Button: 'key label hotkey plain dimColor variant onPress'.split(' '),
  Input: 'key label placeholder value submitLabel rows onInput onSubmit'.split(' '),
  Select: 'key label options value onSelect'.split(' '),
  Markdown: ['key', 'text'],
  Code: ['source', 'language', 'path'],
  Link: ['href', 'label'],
  Svg: ['source', 'alt', 'width', 'height'],
};
// claude-code.d.ts 2.1.358. In particular only alignItems accepts stretch.
const ENUMS: Record<string, readonly (string | boolean)[]> = {
  alignSelf: ['flex-start', 'center', 'flex-end', 'auto'],
  alignItems: ['flex-start', 'center', 'flex-end', 'stretch'],
  justifyContent: ['flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly'],
  flexDirection: ['row', 'column', 'row-reverse', 'column-reverse'],
  flexWrap: ['nowrap', 'wrap', 'wrap-reverse'],
  position: ['relative', 'absolute'],
  overflow: ['visible', 'hidden'],
  overflowX: ['visible', 'scroll'],
  overflowY: ['scroll'],
  display: ['flex', 'none'],
  size: ['caption', 'footnote', 'body', 'heading', 'title'],
  weight: ['regular', 'medium', 'semibold', 'bold'],
  wrap: ['wrap', 'end', 'middle', 'truncate', 'truncate-start', 'truncate-middle', 'truncate-end', 'clip'],
  variant: ['primary', 'secondary'],
  plain: [true],
};
// Tab and newline are the only control characters a tree may hold.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/;
const LEAVES = new Set(['Client', 'Input', 'Select', 'Markdown', 'Code', 'Svg']);
const COLORS = new Set([
  'text', 'inverseText', 'success', 'error', 'warning', 'suggestion', 'inactive', 'merged', 'subtle', 'promptBorderShimmer',
  'userMessageBackground', 'userMessageBackgroundHover',
]);

// Fills are see-through hex colors, which only the desktop app blends.
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/;
let surface = 'desktop';

const checkColor = (value: string) =>
  assert.ok(COLORS.has(value) || (surface === 'desktop' && HEX.test(value)), `Unknown color ${value} on ${surface}`);

interface Drawn {
  type: keyof Elements;
  props: Record<string, any>;
  children: Array<Drawn | string>;
}

function element(type: keyof Elements) {
  return ({ children = [], ...props }: Record<string, any>): Drawn => {
    for (const [name, value] of Object.entries(props)) {
      assert.ok(PROPS[type].includes(name), `${type} takes no "${name}"`);
      assert.notEqual(value, undefined, `${type} "${name}" is undefined`);
      if (typeof value === 'string') assert.doesNotMatch(value, CONTROL, `${type} "${name}"`);
      if (/color$/i.test(name) && name !== 'dimColor') checkColor(value);
    }
    if (LEAVES.has(type)) assert.equal(children.length, 0, `${type} takes no children`);
    if (type === 'Box' || type === 'Text' || type === 'Button') {
      for (const child of children) assert.ok(child && (typeof child === 'object' || typeof child === 'string'));
    }
    if (props.hover && type === 'Text') {
      assert.deepEqual(Object.keys(props.hover), ['color']);
      checkColor(props.hover.color);
    } else if (props.hover) {
      assert.ok(props.key, 'A hover needs a key to scope it');
      assert.deepEqual(Object.keys(props.hover), ['backgroundColor']);
      checkColor(props.hover.backgroundColor);
    }
    if (type === 'Svg') {
      assert.equal(surface, 'desktop', 'Only the desktop app draws an Svg');
      assert.match(props.source, /^<svg [^]*<\/svg>$/);
      assert.equal(typeof props.alt, 'string');
    }
    if (type === 'Button') {
      const pulled = children.flatMap((c: Drawn | string) => (typeof c === 'string' ? [] : walk(c))).find((n: Drawn) => Object.entries(n.props).some(([name, x]) => name.startsWith('margin') && Number(x) < 0));
      assert.equal(pulled, undefined, 'Claude Code refuses a negative margin inside a Button');
    }
    if (type === 'Text') assert.ok(children.every((c: unknown) => typeof c === 'string' && !CONTROL.test(c)));
    if (type === 'Box') assert.ok(children.every((c: unknown) => typeof c === 'object'));
    if (type === 'Button') {
      assert.equal(typeof props.onPress, 'function');
      assert.ok(typeof props.label === 'string' && props.label.trim(), 'A Button needs a name');
      if (props.hotkey !== undefined) assert.match(props.hotkey, /^[\x21-\x40\x5b-\x7e]$/);
      const inside = (node: Drawn | string): void => {
        if (typeof node === 'string') return;
        assert.ok(['Box', 'Text', 'Svg'].includes(node.type), `A Button cannot hold a ${node.type}`);
        if (node.type === 'Box') {
          assert.notEqual(node.props.position, 'absolute');
          assert.equal(node.props.blur, undefined);
          assert.notEqual(node.props.overflowX, 'scroll');
          assert.notEqual(node.props.overflowY, 'scroll');
        }
        node.children.forEach(inside);
      };
      children.forEach(inside);
    }
    if (type === 'Select') {
      const values = props.options.map((o: { value: string }) => o.value);
      assert.ok(values.length <= 64, `Select ${props.key} has ${values.length} options, and Claude Code takes 64`);
      assert.ok(values.length > 0 && new Set(values).size === values.length, `Select ${props.key} options`);
      assert.ok(values.includes(props.value), `Select ${props.key} has no option "${props.value}"`);
    }
    if (type === 'Input' || type === 'Select') assert.equal(typeof props.key, 'string');
    if (type === 'Link') assert.match(props.href, /^https:/);
    return { type, props, children };
  };
}

const el = Object.fromEntries(
  (Object.keys(PROPS) as Array<keyof Elements>).map((type) => [type, element(type)])
) as unknown as Elements;

const walk = (node: Drawn | string): Drawn[] =>
  typeof node === 'string' ? [] : [node, ...node.children.flatMap(walk)];

class Screen {
  readonly nodes: Drawn[];
  readonly tree: Drawn;
  constructor(private readonly sb: Sidebar, on = 'desktop', columns?: number, scroll?: { rows: number; scrollOffset: number }) {
    surface = on;
    this.tree = drawSidebar({ sb, el, surface, ...scroll, ...(columns && { columns }) }) as unknown as Drawn;
    this.nodes = walk(this.tree);
    for (const { type, props } of this.nodes) {
      for (const [key, value] of Object.entries(props)) {
        const allowed = ENUMS[key];
        if (allowed) assert.ok(allowed.includes(value), `${type}.${key} rejects ${value}`);
        if (/^(padding|margin|gap|rowGap|columnGap)/.test(key) && typeof value !== 'number') {
          assert.ok(['xs', 'sm', 'md', 'lg', 'xl'].includes(value), `Invalid spacing ${key}=${value}`);
        }
      }
      if (props.maxLines !== undefined) assert.ok(Number.isInteger(props.maxLines) && props.maxLines >= 1);
      if (props.blur !== undefined) assert.ok(props.blur >= 0 && props.blur <= 4);
    }
    const shadows = this.nodes.filter((n) => n.props.blur !== undefined);
    assert.ok(shadows.length <= 4);
    for (const shadow of shadows) {
      assert.equal(shadow.children.length, 0);
      assert.equal(shadow.props.position, 'absolute');
      assert.equal(shadow.props.borderStyle, 'round');
      assert.ok(shadow.props.left > 0 && shadow.props.left === shadow.props.right);
    }
    const keys = this.nodes.filter((n) => n.type !== 'Box').flatMap((n) => (n.props.key === undefined ? [] : [n.props.key]));
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], 'Keys must be unique');
    assert.ok(this.nodes.length < 20_000);
    const depth = (n: Drawn | string): number => (typeof n === 'string' ? 0 : 1 + Math.max(0, ...n.children.map(depth)));
    assert.ok(depth(this.tree) <= 32);
    const scrollers = this.nodes.filter((n) => n.props.overflowY === 'scroll');
    assert.equal(scrollers.length, 1);
  }
  parent(child: Drawn): Drawn {
    const parent = this.nodes.find((n) => n.children.includes(child));
    if (!parent) throw new Error('Expected a parent box');
    return parent;
  }
  get text(): string {
    return this.nodes.flatMap((n) => [
      ...n.children.filter((c): c is string => typeof c === 'string'),
      ...(n.children.length === 0 ? [n.props.label ?? n.props.text ?? n.props.source ?? ''] : []),
    ]).join('\n');
  }
  find(key: string | RegExp): Drawn | undefined {
    return this.nodes.find((n) => n.type !== 'Box' && (typeof key === 'string' ? n.props.key === key : key.test(n.props.key ?? '')));
  }
  get(key: string | RegExp): Drawn {
    const node = this.find(key);
    assert.ok(node, `Nothing drawn with key ${key}`);
    return node;
  }
  press(key: string | RegExp) {
    const node = this.get(key);
    if (node.type !== 'Client') return node.props.onPress({ surface: 'desktop' });
    assert.equal(node.props.module, './backdrop.ts');
    backdrop(null, {
      elements: { Box: element('Box') },
      onPointer: (send) => {
        send({ type: 'move' });
        send({ type: 'down', button: 'left' });
        send({ type: 'up', button: 'left' });
      },
      post: (data) => {
        assert.equal(data, 'dismiss');
        this.sb.closeFloating();
      },
    });
  }
}

// ---------------------------------------------------------------- A project

const task = (id: string, more: Partial<TaskRecord> = {}): TaskRecord =>
  ({ id, title: `Title of ${id}`, notes: '', status: 'todo', stage: null, links: [], createdAt: AT, updatedAt: AT, ...more });

const worker = (workerId: string, taskId: string, more: Partial<WorkerRunMeta> = {}): WorkerRunMeta => ({
  workerId, taskId, title: `Run ${workerId}`, role: 'implementation', provider: 'codex', model: 'm1', reasoningEffort: 'high',
  status: 'running', orchestratorNotified: false, createdAt: AT, ...more,
});

const question = (id: string, more: Partial<PendingQuestionSet> = {}): PendingQuestionSet => ({
  id, owner: 'orchestrator', taskId: 'TASK-1', status: 'pending', createdAt: AT,
  questions: [{ header: 'Scope', question: `Question ${id}?`, context: 'Because', options: ['Small (Recommended)', 'Large'] }],
  ...more,
});

function project(more: Partial<WorkstreamSnapshot> = {}): WorkstreamSnapshot {
  const empty = createFallbackSnapshot();
  return {
    ...empty,
    workstream: { id: 'ws_default', name: 'Default', description: 'Main work' },
    workstreams: [
      {
        id: 'ws_default', name: 'Default', description: 'Main work', createdAt: AT, updatedAt: AT, active: true,
        incompleteTasks: 2, completedTasks: 1, totalTasks: 3, runningWorkers: 1,
      },
    ],
    workspaceRepos: [{ id: 'r', name: 'r', path: ROOT, github: { owner: 'o', repo: 'r' } }],
    state: { ...empty.state, active: true, initialized: true, title: 'App', workspaceRoot: ROOT, workstreamDir: `${ROOT}/.workstream` },
    detectedClis: [
      {
        provider: 'codex', label: 'Codex', binary: 'codex', available: true, path: '/bin/codex', version: '1.0',
        suggestedModels: ['m1', 'm2', 'm1'], supportsResume: true, supportsOutputSchema: true,
      },
      {
        provider: 'droid', label: 'Droid', binary: null, available: false, path: null, installCommand: 'install droid',
        installState: 'error', installMessage: 'No network', suggestedModels: [], supportsResume: true, supportsOutputSchema: false,
      },
      {
        provider: 'claude', label: 'Claude Code', binary: 'claude', available: true, path: '/bin/claude', suggestedModels: ['c1'],
        supportsResume: true, supportsOutputSchema: false, authStatus: 'unauthenticated', loginCommand: 'claude /login',
      },
    ],
    ...more,
  };
}

const full = () => project({
  tasks: [
    task('TASK-1', {
      status: 'in_review', priority: 'Urgent',
      links: [
        { pr_url: 'https://github.com/o/r/pull/7' }, { document: { path: 'tasks/TASK-1/plan.md', label: 'Plan' } },
        { document: { path: 'tasks/TASK-1/plan.md' } },
        { session_id: 'none' },
      ],
      githubIssue: { owner: 'o', repo: 'r', number: 3, url: 'https://github.com/o/r/issues/3' },
    }),
    task('TASK-2', { status: 'in_progress', parentTaskId: 'TASK-1' }),
    task('TASK-3', { status: 'done' }),
  ],
  waitingTaskIds: ['TASK-1'],
  workers: [
    worker('w1', 'TASK-2', { latestActivity: 'Reading' }),
    worker('w2', 'TASK-1', { status: 'completed', finishedAt: AT }),
    worker('w3', 'TASK-3', { status: 'failed', failureReason: 'cli_not_found', orchestratorNotified: true, archived: true }),
  ],
  pendingQuestions: [question('q1'), question('q2')],
  attentionItems: [{ id: 'a1', note: 'Read this', target: 'x.md', resolvedPath: `${ROOT}/x.md`, dismissed: false, createdAt: AT }],
  sharedFiles: [{ relativePath: 'notes.md', absolutePath: `${ROOT}/.workstream/shared/notes.md`, sizeBytes: 1, updatedAt: AT }],
});

const PRS = {
  repo: 'o/r',
  prs: [
    { number: 7, headRefOid: 'a'.repeat(40), title: 'Seven', state: 'OPEN', isDraft: false, url: 'https://github.com/o/r/pull/7', headRefName: 'ws/a', repo: 'o/r', additions: 3, deletions: 1, updatedAt: AT, ciStatus: 'pass' },
    { number: 6, title: 'Six', state: 'MERGED', isDraft: false, url: 'https://github.com/o/r/pull/6', headRefName: 'ws/b', repo: 'o/r', additions: 0, deletions: 0, updatedAt: AT, ciStatus: 'none' },
  ],
};

const HANDOFF = {
  workerId: 'w2', taskId: 'TASK-1', timestamp: '2026-01-02T04:00:00.000Z', successState: 'partial', returnToOrchestrator: true,
  handoff: {
    whatWasImplemented: 'All', whatWasLeftUndone: 'Docs', salientSummary: 'Did it',
    verification: { commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'ok' }] },
    discoveredIssues: [{ severity: 'blocking', description: 'Leak', suggestedFix: 'Close it' }],
  },
};

function transcript(workerId: string, meta: WorkerRunMeta) {
  const action = { id: '1', kind: 'command', toolName: 'sh', label: 'sh', detail: '\x1b[31mls\x1b[0m\r', isError: true };
  return {
    worker: meta,
    handoff: workerId === 'w2' ? HANDOFF : null,
    transcript: {
      workerId, entries: [], producedFiles: [], eventCount: 1, metrics: { durationMs: 61_000, numTurns: 2 },
      rounds: [
        {
          index: 1, prompt: { kind: 'orchestrator', text: 'Line\n'.repeat(9), ts: AT }, status: 'completed', endedAt: AT, durationMs: 5_000,
          segments: [
            { kind: 'activity', steps: [{ kind: 'thinking', text: 'Hm' }, { kind: 'action', action }] },
            { kind: 'error', text: '\x1b[1mBad\x1b[0m\nworse' },
            { kind: 'conclusion', text: 'Finished **it**' },
          ],
          producedFiles: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name: `${name}.ts`, relativePath: `src/${name}.ts`, absPath: `${ROOT}/src/${name}.ts`, kind: 'created', ext: 'ts' })),
        },
        { index: 2, prompt: { kind: 'user', text: 'More', ts: AT }, segments: [], producedFiles: [] },
      ],
    },
  };
}

interface Call { tool: string; args: Record<string, any> }

/** Claude Code as the sidebar sees it, answering from one snapshot that a test may change. */
class Fake implements Host {
  calls: Call[] = [];
  said: Array<{ text: string; from: string }> = [];
  toasts: string[] = [];
  redraws = 0;
  refuse: string | null = null;
  answers: Record<string, (args: Record<string, any>) => ToolResult | Promise<ToolResult>> = {};
  constructor(public snapshot: WorkstreamSnapshot) {}

  async call(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
    this.calls.push({ tool, args });
    if (this.answers[tool]) return this.answers[tool](args);
    if (tool === 'app_get_snapshot' || tool === 'app_init_workstream') return { structuredContent: structuredClone(this.snapshot) };
    if (tool === 'app_list_prs') return { structuredContent: PRS };
    if (tool === 'app_get_worker_transcript') {
      const id = String(args.workerId);
      return { structuredContent: transcript(id, this.snapshot.workers.find((w) => w.workerId === id)!) };
    }
    if (tool === 'app_switch_workstream') {
      const id = String(args.workstreamId ?? '');
      const target = (this.snapshot.workstreams ?? []).find((stream) => stream.id === id || stream.name === id);
      if (!target) {
        return { isError: true, content: [{ type: 'text', text: `Workstream "${id}" not found.` }] };
      }
      const next = structuredClone(this.snapshot);
      next.workstream = { id: target.id, name: target.name, ...(target.description && { description: target.description }) };
      next.workstreams = (next.workstreams ?? []).map((stream) => ({ ...stream, active: stream.id === target.id }));
      this.snapshot = next;
      return { structuredContent: structuredClone(next) };
    }
    if (tool === 'app_create_workstream') {
      const name = String(args.name ?? '').trim();
      if (!name) return { isError: true, content: [{ type: 'text', text: 'Workstream name must not be empty.' }] };
      const existing = (this.snapshot.workstreams ?? []).find((stream) => stream.name.trim().toLowerCase() === name.toLowerCase());
      if (existing) {
        return {
          isError: true,
          content: [{ type: 'text', text: `A workstream named "${existing.name}" already exists in this workspace (${existing.id}).` }],
        };
      }
      const next = structuredClone(this.snapshot);
      const id = `ws_${(next.workstreams ?? []).length + 1}`;
      const description = typeof args.description === 'string' && args.description.trim() ? args.description.trim() : undefined;
      const created = {
        id, name, ...(description && { description }), createdAt: AT, updatedAt: AT,
        active: false, incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
      };
      const streams = [...(next.workstreams ?? []), created];
      const activeId = args.activate !== false ? id : next.workstream?.id ?? streams.find((stream) => stream.active)?.id;
      next.workstreams = streams.map((stream) => ({ ...stream, active: stream.id === activeId }));
      if (args.activate !== false) next.workstream = { id, name, ...(description && { description }) };
      this.snapshot = next;
      return { structuredContent: structuredClone(next) };
    }
    return { structuredContent: {} };
  }
  async say(text: string, from: string) {
    if (this.refuse) return this.refuse;
    this.said.push({ text, from });
    return null;
  }
  toast(text: string) { this.toasts.push(text); }
  redraw() { this.redraws += 1; }
  scrollToEnd() {}
  async readFile(file: string) {
    if (file.endsWith('plan.md')) return '# Plan';
    throw new Error(`No such file: ${file}`);
  }
  async copy() { return true; }
  of(tool: string) { return this.calls.filter((c) => c.tool === tool).map((c) => c.args); }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function start(snapshot = full()) {
  const host = new Fake(snapshot);
  const sb = new Sidebar();
  sb.host = host;
  await sb.refresh();
  const show = (surface?: string) => new Screen(sb, surface);
  const press = async (key: string | RegExp) => {
    show().press(key);
    await settle();
  };
  return { host, sb, show, press };
}

// ---------------------------------------------------------------- Tests

describe('Claude Code sidebar: drawing', () => {
  it('draws every view as a tree that Claude Code accepts', async () => {
    const { sb, show, host } = await start();
    sb.tasks.filterOpen = true;
    for (const t of host.snapshot.tasks) sb.tasks.expanded.add(t.id);
    sb.agents.collapsed.clear();
    sb.settings.rolesOpen = true;
    sb.settings.modeHelp = 'balanced';
    sb.settings.requestedMode = 'extreme';
    const [w1, w2] = host.snapshot.workers;
    const views = [
      () => sb.select('tasks'),
      () => { sb.tasks.view = 'board'; },
      () => sb.select('agents'),
      () => { sb.agents.menu = 'w2'; },
      () => sb.select('inbox'),
      () => { sb.inbox.activeId = 'a1'; },
      () => sb.open('prs'),
      () => sb.open('files'),
      () => sb.open('settings'),
      () => sb.startWorkstreamCreate(false),
      () => { sb.cancelWorkstreamCreate(); sb.select('tasks'); sb.workstreamOpen = true; },
      () => { sb.workstreamOpen = false; sb.select('tasks'); },
      () => sb.openSession(w1!),
      () => sb.openSession(w2!),
      () => { for (const id of ['prompt:1', 'reply:1', 'reply:1:0', 'reply:1:1', 'reply:1:files', 'reply:2:receipt']) sb.sessions.get('w2')!.open.add(id); },
      () => sb.openFile(`${ROOT}/plan.md`),
      () => sb.openFile(`file://${ROOT}/gone.ts`),
    ];
    for (const go of views) {
      go();
      await settle();
      for (const surface of ['desktop', 'terminal', 'vscode']) assert.ok(show(surface).text.length > 0);
    }
    assert.match(show().text, /No such file/);
    for (const locale of SUPPORTED_LOCALES) {
      sb.language = locale;
      sb.select('settings');
      assert.doesNotMatch(show().text, /\{\{|undefined/);
    }
  });

  it('shows the loading state, then the reason the server cannot be read', async () => {
    const sb = new Sidebar();
    const host = new Fake(full());
    sb.host = host;
    assert.match(new Screen(sb).text, /Loading Workstream/);
    host.answers.app_get_snapshot = () => { throw new Error('Server not connected'); };
    await sb.refresh();
    assert.match(new Screen(sb).text, /Server not connected/);
    delete host.answers.app_get_snapshot;
    await sb.refresh();
    assert.match(new Screen(sb).text, /Title of TASK-1/);
    assert.equal(sb.error, null);
  });

  it('reads a structured result that arrives as the last text block', async () => {
    const { sb, host } = await start();
    host.snapshot.state.title = 'Renamed';
    host.answers.app_get_snapshot = () => ({
      content: [{ type: 'text', text: 'Snapshot loaded.' }, { type: 'text', text: JSON.stringify(host.snapshot) }],
    });
    await sb.refresh();
    assert.equal(sb.snapshot.state.title, 'Renamed');
  });
});

describe('Claude Code sidebar: look', () => {
  it('gives the desktop app pictures and fills, and the other apps glyphs', async () => {
    const { show } = await start();
    const kinds = (on: string) => new Set(show(on).nodes.map((n) => n.type));
    assert.ok(kinds('desktop').has('Svg'));
    assert.ok(show('desktop').nodes.some((n) => n.props.backgroundColor));
    for (const on of ['terminal', 'vscode']) {
      assert.ok(!kinds(on).has('Svg'));
      assert.ok(show(on).nodes.every((n) => !n.props.backgroundColor));
    }
  });

  it('gives the task list the sizes of the web page on the desktop app', async () => {
    const { sb, show } = await start();
    const line = (key: string) => show().get(key).children[0] as Drawn;
    // Each is 4px higher than what shows, for the highlight under the pointer to lose its own corners.
    assert.equal(line('group:waiting').props.height, 1.6);
    assert.equal(line('task:TASK-3').props.height, 2);
    assert.equal(line('task:TASK-3').props.backgroundColor, undefined);
    sb.tasks.expanded.add('TASK-3');
    assert.match(line('task:TASK-3').props.backgroundColor, /^#/);
    // The corners come from a see-through frame around the button. One that shows would double the fill.
    const around = (inner: Drawn) => show().nodes.find((n) => n.children.some((c) => typeof c === 'object' && (c === inner || (c.props.key !== undefined && c.props.key === inner.props.key))));
    const held = around(show().get('task:TASK-3'))!;
    assert.ok(held.props.marginTop < 0 && held.props.marginLeft < 0);
    const corner = show().nodes.find((n) => n.props.borderStyle === 'bold' && walk(n).some((c) => c.props.key === 'task:TASK-3'))!;
    assert.equal(corner.props.borderStyle, 'bold');
    assert.equal(corner.props.borderColor, '#00000000');
    assert.equal(show('terminal').get('task:TASK-3').children.some((c) => typeof c === 'object' && 'height' in c.props), false);
  });

  it('gives every page controls and rows of the same few heights on the desktop app', async () => {
    const { sb } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    for (const tab of ['tasks', 'agents', 'inbox', 'prs', 'files', 'settings', 'session'] as const) {
      if (tab === 'session') sb.openSession(sb.snapshot.workers[0]!);
      else sb.open(tab);
      const { nodes } = new Screen(sb);
      const pressed = new Set(nodes.filter((n) => n.type === 'Button').map((n) => n.children[0]));
      for (const node of nodes) {
        const { type, props } = node;
        if (type !== 'Box' || props.height === undefined) continue;
        // The clipped Markdown and its fade have their own line height.
        if (node.children.some((c) => typeof c !== 'string' && (c.type === 'Markdown' || c.props.source?.includes('id="fade"')))) continue;
        const sizes = [0, 0.05, 0.8, 0.9, 1, 1.1, 1.2, 1.4, 1.6, 1.8, 2];
        // What a button holds is 2px or 3px larger on each side than what shows of it.
        const shown = pressed.has(node) ? [0, 0.2, 0.3].map((by) => Math.round((props.height - by) * 100) / 100) : [props.height];
        assert.ok(shown.some((height) => sizes.includes(height)), `${tab} has a box of ${props.height} lines`);
      }
    }
  });

  it('shows a bare clock and muted label only on the two time filters', async () => {
    const snapshot = full();
    snapshot.workers.push(worker('idle', 'TASK-2', { status: 'completed', orchestratorNotified: true }));
    const { sb, show } = await start(snapshot);
    sb.open('agents');
    for (const key of ['window-idle', 'window-archived']) {
      const trigger = (screen: Screen) => {
        const control = screen.get(key);
        const icons = walk(control).filter((n) => n.type === 'Svg');
        assert.deepEqual(icons.map((n) => n.props.source), [ICONS.clock.source, ICONS.smallDown.source]);
        const row = control.children[0] as Drawn;
        assert.ok(row.props.key);
        assert.equal(row.props.backgroundColor, undefined);
        const label = walk(row).find((n) => n.type === 'Text')!;
        assert.equal(label.props.size, 'caption');
        assert.equal(label.props.weight, 'medium');
        assert.equal(label.props.color, '#8b8f9a');
        assert.equal(label.props.hover.color, 'subtle');
      };
      trigger(show());
      show().press(key);
      const open = show();
      trigger(open);
      assert.equal(open.nodes.filter((n) => n.props.key?.startsWith(`pick:${key}:`)).length, 7);
      open.press(`pick:${key}:1h`);
      assert.equal(sb.popup, null);
      assert.equal(show().get(key).props.label, '1 hour');
      assert.equal(show('terminal').get(key).type, 'Select');
    }
    for (const key of ['default-cli', 'model:w1']) {
      if (key === 'default-cli') sb.open('settings');
      else sb.openSession(snapshot.workers[0]!);
      await settle();
      assert.ok(!walk(show().get(key)).some((n) => n.props.source === ICONS.clock.source));
    }
  });

  it('drops the names beside logos and icons in a narrow pane', async () => {
    const { sb } = await start();
    sb.open('files');
    const words = (columns: number, key: string) =>
      walk(new Screen(sb, 'desktop', columns).get(key)).flatMap((n) => n.children).filter((c) => typeof c === 'string');
    assert.ok(words(90, 'tab:tasks').includes('Tasks'));
    assert.ok(!words(36, 'tab:tasks').includes('Tasks'));
    assert.equal(new Screen(sb, 'desktop', 36).find('tab:files'), undefined, 'The open tab has nothing to press');
    assert.ok(new Screen(sb, 'desktop', 36).text.split('\n').includes('Files'));
    sb.open('tasks');
    assert.ok(words(90, 'task:TASK-3').length > words(36, 'task:TASK-3').length);
  });

  for (const [tab, key] of [
    ['tasks', 'filter'], ['tasks', 'tab-menu'], ['tasks', 'wave'], ['agents', 'wave'], ['agents', 'window-archived'], ['agents', 'agent-menu:w1'],
    ['settings', 'default-cli'], ['settings', 'mode-help:balanced'], ['settings', 'mode:extreme'], ['prs', 'method:7'],
    ['session', 'model:w1'], ['session', 'effort:w1'], ['session', 'tier:w1'],
  ] as const) {
    it(`closes ${key} in ${tab} on either press or both orders and reopens it`, async () => {
      const { sb, show, host } = await start();
      if (tab === 'session') sb.openSession(sb.snapshot.workers[0]!);
      else sb.open(tab);
      await settle();
      const outside = 'close-floating';
      const placed = (screen: Screen) => screen.nodes.filter((n) => n.props.position === 'absolute' && n.props.width !== undefined).length;
      assert.equal(show().find(outside), undefined);
      for (const sequence of [[key], [outside], [outside, key], [key, outside]]) {
        show().press(key);
        const open = show();
        assert.ok(sb.floating);
        open.get(outside);
        if (key === 'wave') open.get('wave:w1');
        else if (key === 'filter') open.get('filter-agents');
        else if (key === 'tab-menu') open.get('open:files');
        else if (key === 'agent-menu:w1') open.get('agent-open:w1');
        else if (key === 'mode:extreme') open.get('mode-confirm');
        else if (key === 'mode-help:balanced') assert.match(open.text, /moderate Worker calls/);
        else open.get(/^pick:/);
        if (key !== 'wave' && !String(key).startsWith('mode')) assert.equal(placed(open), 1);
        assert.ok(!open.nodes.some((n) => n.type === 'Select'));
        // Dispatch both handlers from the same drawing, even if the first requested a redraw.
        for (const target of sequence) open.press(target);
        assert.equal(sb.floating, false, sequence.join(' then '));
        const closed = show();
        assert.equal(closed.find(outside), undefined);
        assert.equal(placed(closed), 0);
        assert.equal(closed.find('mode-confirm'), undefined);
      }
      show().press(key);
      assert.ok(show().get(outside));
      assert.equal(host.of('app_update_worker_profile').length, 0);
    });
  }

  it('covers the tabs and blank space below a short page with the backdrop client', async () => {
    const { sb } = await start(project());
    const draw = () => new Screen(sb, 'desktop', 36, { rows: 50, scrollOffset: 0 });
    draw().press('tab-menu');
    const screen = draw();
    const cover = screen.tree.children[0] as Drawn;
    assert.equal(screen.tree.props.minHeight, 50);
    assert.equal(cover.props.position, 'absolute');
    assert.deepEqual(['top', 'left', 'right', 'bottom'].map((edge) => cover.props[edge]), [0, 0, 0, 0]);
    assert.equal(cover.props.flexDirection, 'column');
    const area = screen.get('close-floating');
    assert.equal(area.type, 'Client');
    assert.equal(screen.parent(area), cover);
    assert.equal(area.props.width, '100%');
    assert.ok(area.props.height >= 50);
    const scrolled = new Screen(sb, 'desktop', 36, { rows: 50, scrollOffset: 2100 });
    assert.ok(scrolled.get('close-floating').props.height >= 2150);
  });

  it('posts only on left release and paints nothing on hover', () => {
    const messages: string[] = [];
    const area = backdrop(null, {
      elements: { Box: element('Box') },
      post: (data) => messages.push(data),
      onPointer(send) {
        send({ type: 'move' });
        send({ type: 'up', button: 'right' });
        send({ type: 'down', button: 'left' });
        assert.deepEqual(messages, []);
        send({ type: 'up', button: 'left' });
      },
    });
    assert.deepEqual(messages, ['dismiss']);
    assert.deepEqual(area, { type: 'Box', props: {}, children: [] });
  });

  it('draws the words of an empty field itself, until the field has the keyboard or text', async () => {
    const { sb, show } = await start();
    const { key, placeholder } = show().get(/^tasks-search/).props;
    const words = 'Search tasks...';
    const drawn = () => show().text.split('\n').includes(words);
    assert.equal(placeholder, undefined);
    assert.ok(drawn());
    sb.focused = key;
    assert.ok(!drawn());
    sb.focused = null;
    show().get(key).props.onInput('x');
    assert.ok(!drawn());
    assert.equal(show('terminal').get(/^tasks-search/).props.placeholder, words);
  });

  it('keeps multi-line activity, titles and paths on one line without flattening prose or code', async () => {
    const { sb, show } = await start();
    const lines = Array.from({ length: 16 }, (_, i) => `cmd  \t${i}`);
    const worker = sb.snapshot.workers[0]!;
    worker.latestActivity = lines.join('\r\n');
    worker.title = '  First\n   second';
    sb.select('agents');
    for (const surface of ['desktop', 'terminal', 'vscode']) {
      const screen = show(surface);
      const labels = screen.nodes.filter((n) => n.props.wrap === 'truncate-end').flatMap((n) => n.children);
      assert.ok(labels.includes(lines.map((_, i) => `cmd ${i}`).join(' ')));
      assert.ok(labels.includes('First second'));
      const v = { sb, el, surface };
      const value = 'first\n  second\tword';
      const label = text(v, value, { wrap: 'truncate-start' }) as Drawn;
      assert.deepEqual(label.children, ['first second word']);
      assert.deepEqual((text(v, value, { maxLines: 2 }) as Drawn).children, [value]);
      assert.equal((markdown(v, value) as Drawn).props.text, value);
      assert.equal((code(v, value, 100) as Drawn).props.source, value);
    }
  });

  const shadeFill = (tree: Drawn) => walk(tree).find((n) => n.props.backgroundColor === 'userMessageBackground' && n.props.flexGrow === 1);
  const tabDock = (tree: Drawn) => walk(tree).find((n) => n.props.position === 'absolute' && n.props.backgroundColor === 'userMessageBackground');

  it('pins only the desktop strip on every page and keeps its menu, tabs and close targets live', async () => {
    const { sb } = await start();
    const draw = (scrollOffset = 12, target = 'desktop') => new Screen(sb, target, 33, { rows: 28, scrollOffset });
    for (const page of ['tasks', 'agents', 'inbox', 'prs', 'files', 'settings', 'session'] as const) {
      if (page === 'session') sb.openSession(sb.snapshot.workers[0]!);
      else sb.open(page);
      await settle();
      const screen = draw();
      const strip = tabDock(screen.tree)!;
      assert.deepEqual([strip.props.top, strip.props.left, strip.props.right], [11, 0, 0]);
      assert.equal(strip.props.top + strip.props.paddingTop / 2, 12.5);
      assert.ok(screen.tree.children.some(child => typeof child !== 'string' && Math.round(child.props.height * 20) === 37));
      if (page !== 'session') assert.notEqual(screen.tree.props.overflow, 'hidden');
      assert.equal(screen.nodes.filter(n => n.props.key === 'tab-menu').length, 1);
      assert.ok(walk(strip).includes(screen.get('tab-menu')));
      assert.ok(walk(strip).some(n => n.props.height === ph(1)));
      assert.ok(walk(strip).every(n => !n.props.key || /^(tab:|close:|tab-menu$)/.test(n.props.key)));
      for (const plain of [draw(0), draw(12, 'terminal'), draw(12, 'vscode')]) {
        assert.equal(tabDock(plain.tree), undefined);
        plain.get('tab-menu');
      }
    }
    draw().press('tab-menu');
    const menu = draw();
    assert.ok(menu.nodes.some(n => n.props.top === ph(32) && walk(n).includes(menu.get('open:files'))));
    assert.equal(menu.parent(menu.get('close-floating')).props.bottom, -28);
    const layer = menu.parent(tabDock(menu.tree)!);
    assert.equal(layer.props.overflow, 'hidden');
    assert.deepEqual([layer.props.top, layer.props.bottom], [0, 0]);
    menu.press('close-floating');
    assert.equal(draw().find('open:files'), undefined);
    draw().press('tab-menu');
    draw().press('open:files');
    assert.equal(sb.activeId, 'files');
    draw().press('close:files');
    assert.ok(!sb.tabs.some(t => t.id === 'files'));
    draw().press('tab:tasks');
    assert.equal(sb.activeId, 'tasks');
  });

  for (const tab of ['prs', 'agents'] as const) it(`keeps the last ${tab} menu reachable past the end of a long page`, async () => {
    const workers = Array.from({ length: 20 }, (_, i) => worker(`w${i + 1}`, 'TASK-1', {
      status: 'completed', orchestratorNotified: true,
    }));
    const { sb, host } = await start(project({ workers }));
    host.answers.app_list_prs = () => ({ structuredContent: {
      repo: PRS.repo, prs: workers.map((_, i) => ({ ...PRS.prs[0]!, number: i + 1 })),
    } });
    sb.open(tab);
    await settle();
    surface = 'desktop';
    const pane = paneRenderer();
    const draw = (scrollOffset: number) => pane.render({ sb, el, surface, rows: 20, columns: 36, scrollOffset }) as Drawn;
    const trigger = tab === 'prs' ? 'method:20' : 'agent-menu:w20';
    const last = tab === 'prs' ? 'pick:method:20:rebase' : 'agent-archive:w20';
    const press = (tree: Drawn, key: string) => walk(tree).find(n => n.props.key === key)!.props.onPress();
    const check = (tree: Drawn) => {
      const menu = walk(tree).find(n => n.props.top === ph(32) && walk(n).some(c => c.props.key === last));
      assert.ok(menu, 'last choice is still drawn below the trigger');
      for (const ancestor of walk(tree).filter(n => n.props.overflow === 'hidden')) {
        assert.ok(!walk(ancestor).includes(menu), 'no ancestor clips the options below the last row');
      }
    };
    press(draw(60), trigger);
    const open = draw(60);
    assert.ok(tabDock(open));
    check(open);
    let rest!: () => void;
    pane.scroll(sb, { offset: 65, by: 5, bodyRows: 20, contentRows: 85, origin: { kind: 'person' } }, (_, finish) => {
      rest = finish;
      return { cancel() {} };
    });
    check(draw(65));
    rest();
    const settled = draw(65);
    assert.ok(tabDock(settled));
    check(settled);
    press(settled, last);
    assert.equal(sb.floating, false);
    if (tab === 'prs') assert.equal(sb.prs.method.get(20), 'rebase');
    else assert.deepEqual(host.of('app_archive_worker'), [{ workerId: 'w20', archived: true, workspaceRoot: ROOT }]);
  });

  it('shares the scroll pause with the wave page without redrawing its body or folding on sync', async () => {
    const { sb, host } = await start();
    surface = 'desktop';
    const pane = paneRenderer();
    const draw = (scrollOffset: number) => pane.render({ sb, el, surface, rows: 28, columns: 36, scrollOffset }) as Drawn;
    const pending = new Set<() => void>();
    const move = (offset: number, by: number, kind: 'person' | 'plugin' = 'person') =>
      pane.scroll(sb, { offset, by, bodyRows: 28, contentRows: 80, origin: { kind } }, (ms, fn) => {
        assert.equal(ms, 120);
        pending.add(fn);
        return { cancel: () => pending.delete(fn) };
      });
    const body = (tree: Drawn) => walk(tree).find(n => n.props.overflowY === 'scroll')!.children[0];
    walk(draw(0)).find(n => n.props.key === 'tab-menu')!.props.onPress();
    const open = draw(0);
    const before = host.redraws;
    for (let offset = 1; offset <= 10; offset++) {
      move(offset, 1);
      const tree = draw(offset);
      assert.equal(sb.menuOpen, false);
      assert.equal(tabDock(tree), undefined);
      assert.equal(body(tree), body(open));
      assert.ok(walk(tree).some(n => n.props.top === offset + 28 - 2.2 && walk(n).some(c => c.props.key === 'wave')));
    }
    assert.equal(host.redraws, before);
    assert.equal(pending.size, 1);
    for (const finish of pending) finish();
    pending.clear();
    assert.equal(host.redraws, before + 1);
    assert.equal(tabDock(draw(10))!.props.top, 9);
    pane.invalidate();
    assert.equal(tabDock(draw(10))!.props.top, 9);
    move(11, 1, 'plugin');
    assert.equal(tabDock(draw(11))!.props.top, 10);
    move(7, -4);
    sb.open('agents');
    assert.ok(tabDock(draw(7)));
    assert.equal(pending.size, 0);
    move(0, -7);
    const top = draw(0);
    assert.equal(tabDock(top), undefined);
    assert.equal(walk(top).filter(n => n.props.key === 'tab-menu').length, 1);
  });

  it('covers the sides and bottom of the floating composer with one spare row for rounding', async () => {
    const { sb, show } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    const draw = () => new Screen(sb, 'desktop', 33, { rows: 28, scrollOffset: 12 });
    const check = (screen: Screen, cardHeight: number) => {
      const fill = shadeFill(screen.tree)!;
      assert.equal(fill.props.flexGrow, 1);
      const shade = screen.parent(fill);
      const { position, left, right, height, bottom } = shade.props;
      assert.deepEqual([position, left, right, bottom], ['absolute', 0, 0, -1]);
      assert.equal(height, ph(20 + cardHeight + 11) + 1);
      const fade = shade.children[0] as Drawn;
      assert.equal(fade.type, 'Svg');
      assert.match(fade.props.source, /width="100%" height="20"/);
      assert.match(fade.props.source, /#fff.*prefers-color-scheme:dark.*#191919/);
      assert.match(fade.props.source, /stop-opacity="0".*offset="0.9" stop-opacity="1"/);
      const stack = screen.parent(shade);
      assert.equal(stack.children[0], shade);
      assert.ok(walk(stack.children.at(-1)!).includes(screen.get(/^draft:/)));
      assert.equal(walk(stack).filter((n) => n.props.blur).length, 1);
    };
    const first = draw();
    check(first, 78);
    first.get(/^draft:/).props.onInput('a\nb\nc');
    sb.sessions.get('w1')!.error = 'Failed to send a message';
    check(draw(), 118);
    for (const screen of [show(), show('terminal'), show('vscode')]) assert.equal(shadeFill(screen.tree), undefined);
  });

  it('anchors the desktop composer within the page and reserves room for notices and draft growth', async () => {
    const { sb, show } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    const session = sb.sessions.get('w1')!;
    const draw = () => new Screen(sb, 'desktop', 33, { rows: 28, scrollOffset: 12 });
    const space = (screen: Screen) => screen.nodes.find((n) => n.props.overflowY)?.props.paddingBottom;
    const first = draw();
    assert.equal(first.tree.props.overflow, 'hidden');
    assert.equal(first.tree.props.minHeight, 28);
    const dock = first.tree.children.at(-1) as Drawn;
    assert.equal(dock.props.position, 'absolute');
    assert.equal(dock.props.top, 39);
    assert.equal(dock.props.bottom, 0);
    assert.equal((dock.children[0] as Drawn).props.flexShrink, 1);
    assert.ok(walk(dock).includes(first.get('session-stop')));
    assert.equal(first.find('wave'), undefined);
    assert.equal(space(first), 12.7);
    const capsule = walk(dock).find((n) => n.props.backgroundColor === FILL.group && n.props.height === ph(22))!;
    assert.equal(capsule.props.paddingX, px(8));
    assert.equal(capsule.props.borderStyle, 'round');
    const backing = walk(dock).find((n) => n.children.includes(capsule))!;
    assert.equal(backing.props.backgroundColor, RAISED);
    assert.equal(backing.props.alignSelf, 'flex-start');
    assert.equal(backing.props.borderStyle, 'round');
    first.get(/^draft:/).props.onInput('a\nb\nc');
    const grown = draw();
    assert.equal(Math.round((space(grown) - space(first)) * 10), 40);
    grown.get('session-send');
    session.error = 'Failed to send a message';
    assert.ok(space(draw()) > space(grown));
    const tail = drawSidebar({ sb, el, surface: 'desktop', rows: 28, scrollOffset: 12, atEnd: true }) as Drawn;
    assert.equal((tail.children.at(-1) as Drawn).props.bottom, 0);
    assert.equal((tail.children.at(-1) as Drawn).props.top, undefined);
    for (const key of ['model:w1', 'effort:w1', 'tier:w1']) {
      draw().press(key);
      const menu = draw();
      assert.ok(menu.nodes.some((n) => n.props.bottom > 0 && walk(n).includes(menu.get(/^pick:/))));
      const target = menu.parent(menu.get('close-floating'));
      const stack = menu.parent(menu.parent(shadeFill(menu.tree)!));
      assert.equal(stack.children[1], target);
      assert.deepEqual([target.props.top, target.props.bottom], [-28, -1]);
      menu.press('close-floating');
      assert.equal(sb.floating, false);
    }
    draw().press('tab-menu');
    const menu = draw();
    assert.ok(walk(menu.tree.children[0]!).includes(menu.get(/^draft:/)));
    assert.ok(walk(menu.tree.children[1]!).includes(menu.get('close-floating')));
    menu.press('close-floating');
    for (const screen of [show(), show('terminal'), show('vscode')]) {
      assert.equal((screen.tree.children.at(-1) as Drawn).props.position, undefined);
    }
  });

  for (const order of ['scroll first', 'render first']) it(`folds only for a person and pins on return (${order})`, async () => {
    const { sb, host } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    surface = 'desktop';
    const pane = paneRenderer();
    const pending = new Set<() => void>();
    const draw = (scrollOffset: number, rows = 28) =>
      pane.render({ sb, el, surface: 'desktop', columns: 36, scrollOffset, rows }) as Drawn;
    const move = (offset: number, by: number, contentRows: number, kind: 'person' | 'plugin' = 'person') => {
      if (order === 'render first') draw(offset);
      const follow = pane.scroll(sb, { offset, by, bodyRows: 28, contentRows, origin: { kind } }, (ms, fn) => {
        assert.equal(ms, 120);
        pending.add(fn);
        return { cancel: () => pending.delete(fn) };
      });
      follow?.();
    };
    const rest = () => {
      assert.equal(pending.size, 1);
      for (const finish of pending) finish();
      pending.clear();
    };
    const draft = (tree: Drawn) => walk(tree).find((n) => n.type === 'Input' && /^draft:/.test(n.props.key))!;
    const anchor = (tree: Drawn) => (tree.children.at(-1) as Drawn).props;
    const pinned = (tree: Drawn) => {
      assert.ok(tabDock(tree));
      assert.equal(shadeFill(tree), undefined);
      assert.equal(anchor(tree).bottom, 0);
      assert.equal(anchor(tree).top, undefined);
      assert.equal(anchor(tree).height, undefined);
      assert.equal(pending.size, 0);
    };
    const session = sb.sessions.get('w1')!;
    session.draft.set('unfinished');
    const initial = draft(draw(0));
    pane.toEnd(sb);
    const body = (tree: Drawn) => walk(tree).find((n) => n.props.overflowY === 'scroll')!.children[0];
    const current = draw(10);
    pinned(current);
    for (let offset = 11; offset <= 19; offset++) {
      const next = draw(offset);
      pinned(next);
      assert.equal(body(next), body(current));
    }
    pane.invalidate();
    const updated = draw(20);
    pinned(updated);
    assert.notEqual(body(updated), body(current));
    const before = host.redraws;
    move(18, -2, 48);
    assert.equal(host.redraws, before + Number(order === 'render first'));
    const first = draw(18);
    assert.equal(body(first), body(updated));
    assert.equal(tabDock(first), undefined);
    assert.equal(anchor(first).height, 0);
    assert.equal(anchor(first).overflow, 'hidden');
    assert.ok(shadeFill(first.children.at(-1) as Drawn));
    assert.equal(draft(first).props.key, initial.props.key);
    assert.equal(draft(first).props.value, 'unfinished');
    for (const offset of [17, 16, 15]) {
      move(offset, -1, 48);
      assert.equal(draw(offset), first);
    }
    const folded = host.redraws;
    rest();
    assert.equal(host.redraws, folded + 1);
    assert.ok(shadeFill(draw(15)));
    assert.equal(tabDock(draw(15))!.props.top, 14);
    assert.equal(anchor(draw(15)).top, 42);
    session.error = 'New content';
    assert.equal(anchor(draw(15)).top, 42);
    move(19, 4, 48);
    rest();
    pinned(draw(19)); // Offset rounded down, content rows rounded up.
    draft(draw(19)).props.onInput('a\nb\nc');
    pinned(draw(21));
    move(20, -1, 49);
    rest();
    assert.equal(anchor(draw(20)).top, 47);
    move(21, 1, 49, 'plugin');
    pinned(draw(21));
    let follows = 0;
    host.scrollToEnd = () => { follows++; };
    move(18, -3, 47); // The old offset is beyond the end of a shorter page.
    pinned(draw(18));
    move(18, 0, 47, 'plugin');
    assert.equal(follows, 1);
    move(12, -6, 47);
    draw(12);
    session.page = { first: 'a', last: 'b' };
    assert.equal(anchor(draw(0)).top, 27);
    assert.equal(pending.size, 0);
    move(4, 4, 47);
    draw(4);
    assert.equal(anchor(draw(4, 34)).top, 37);
    assert.equal(pending.size, 0);
    move(8, 4, 47);
    sb.openSession(sb.snapshot.workers[1]!);
    await settle();
    const other = draw(0, 34);
    assert.match(draft(other).props.key, /^draft:w2/);
    assert.equal(anchor(other).top, 33);
    assert.equal(pending.size, 0);
  });

  it('rounds and shadows the composer and keeps all three discs the same size', async () => {
    const { sb, show } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    const session = sb.sessions.get('w1')!;
    for (const action of ['session-stop', 'session-send', 'idle']) {
      if (action === 'session-send') show().get(/^draft:/).props.onInput('Hello');
      session.sending = action === 'idle';
      const screen = show();
      const card = screen.nodes.find((n) => n.props.backgroundColor === 'userMessageBackgroundHover' && walk(n).includes(screen.get(/^draft:/)))!;
      assert.equal(card.props.borderStyle, 'round');
      assert.deepEqual([card.props.paddingX, card.props.paddingY, card.props.rowGap], [0.952, 0.8, 0.4]);
      const shadow = screen.nodes.find((n) => n.props.blur)!;
      const frame = screen.parent(screen.parent(shadow));
      const spread = 3 * shadow.props.blur * 8.4;
      assert.ok((frame.props.paddingX + shadow.props.left) * 8.4 >= spread);
      assert.ok(frame.props.paddingBottom * 10 + shadow.props.bottom * 20 >= spread);
      const disc = action === 'idle' ? walk(card).find((n) => n.props.borderStyle === 'round' && n.props.width)
        : screen.get(action).children[0] as Drawn;
      assert.deepEqual([disc?.props.width, disc?.props.height], [2.857, 1.2]);
    }
    show().press('tab-menu');
    const covered = show();
    const composer = covered.tree.children.at(-1)!;
    assert.ok(!walk(composer).some((n) => n.props.position === 'absolute'));
  });

  it('keeps the composer of a session at one line, and lets it grow with the text', async () => {
    const { host, sb, show } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    const field = () => show().get(/^draft:/).props;
    const height = () => show().nodes.find((n) => n.props.justifyContent === 'center' && n.type === 'Box' && walk(n).some((c) => /^draft:/.test(c.props.key ?? '')))!.props.height;
    assert.deepEqual([field().rows, height()], [2, 1.6]);
    field().onInput('Hi');
    assert.equal(height(), 1.6);
    const before = host.redraws;
    field().onInput('Hi there');
    assert.equal(host.redraws, before, 'A letter that changes nothing draws nothing');
    field().onInput('Hi\nthere');
    assert.equal(host.redraws, before + 1);
    assert.deepEqual([field().rows, height()], [2, 2.6]);
    field().onInput('字'.repeat(60));
    assert.ok(field().rows >= 2 && height() >= 2.6, 'A long line wraps');
    field().onInput('a\n'.repeat(40));
    assert.deepEqual([field().rows, height()], [6, 6.6]);
    assert.equal(show('terminal').get(/^draft:/).props.rows, 3);
  });

  it('picks from a floating list, and narrows a long one', async () => {
    const snap = full();
    const cli = snap.detectedClis.find((c) => c.provider === 'droid')!;
    cli.available = true;
    cli.modelOptions = Array.from({ length: 114 }, (_, i) => ({ id: `m-${i}`, label: `Model ${i}` }));
    snap.profiles.defaultProfile = { provider: 'droid', model: 'm-100', reasoningEffort: 'high' };
    const { sb, show, press } = await start(snap);
    sb.open('settings');
    await press('default-model');
    const offered = () => show().nodes.map((n) => n.props.key).filter((k) => /^pick:default-model:/.test(k ?? ''));
    assert.equal(offered().length, 10);
    assert.equal(offered()[0], 'pick:default-model:m-100');
    show().get(/^find:default-model/).props.onInput('model 113');
    assert.deepEqual(offered(), ['pick:default-model:m-100', 'pick:default-model:m-113']);
    await press('pick:default-model:m-113');
    assert.equal(sb.popup, null);
    assert.equal(sb.settings.profile!.model, 'm-113');
  });

  it('has pages for the agents and the order in the floating filter', async () => {
    const { sb, show, press } = await start();
    await press('filter');
    await press('filter-agents');
    await press('filter-agent:w1');
    assert.deepEqual(sb.tasks.agentIds, ['w1']);
    await press('filter-back');
    await press('filter-order');
    await press('order:asc');
    await press('order:createdAt');
    assert.deepEqual([sb.tasks.sortField, sb.tasks.sortDirection], ['createdAt', 'asc']);
    await press('filter-back');
    show().get(/^filter-search/).props.onInput('no such thing');
    assert.equal(show().find('filter-status:todo'), undefined);
  });

  it('keeps clearing the filter in reach with the panel closed and nothing found', async () => {
    const { sb, show, press } = await start();
    sb.tasks.statuses = ['backlog'];
    assert.ok(show().find('filter-clear'));
    await press('filter');
    assert.ok(show().find('filter-clear'));
    await press('filter-clear');
    assert.deepEqual(sb.tasks.statuses, []);
  });

  it('stays within the size that Claude Code draws, however long the project ran', async () => {
    const snap = full();
    snap.waitingTaskIds = [];
    snap.tasks = Array.from({ length: 900 }, (_, i) => task(`TASK-${i}`, { status: 'done', priority: 'High' }));
    snap.workers = Array.from({ length: 900 }, (_, i) => worker(`w${i}`, `TASK-${i}`, { status: 'completed' }));
    const { sb, show, press } = await start(snap);
    const size = () => JSON.stringify(show().tree).length;
    const rows = () => show().nodes.filter((n) => /^task:/.test(n.props.key ?? '')).length;
    assert.equal(rows(), 100);
    await press('more:tasks:done');
    assert.equal(rows(), 200);
    assert.ok(size() < 1_000_000);
    sb.tasks.view = 'board';
    assert.ok(size() < 1_000_000);
    sb.select('agents');
    assert.ok(size() < 1_000_000);
    sb.open('files');
    assert.ok(size() < 1_000_000);
    assert.equal(show().nodes.filter((n) => /^file:.*plan\.md$/.test(n.props.key ?? '')).length, 100);
  });
});

describe('Claude Code sidebar: long lists', () => {
  it('narrows a list of models that is longer than Claude Code takes', async () => {
    const snap = full();
    const cli = snap.detectedClis.find((c) => c.provider === 'droid')!;
    cli.available = true;
    cli.modelOptions = Array.from({ length: 114 }, (_, i) => ({ id: `m-${i}`, label: `Model ${i}` }));
    snap.profiles.defaultProfile = { provider: 'droid', model: 'm-100', reasoningEffort: 'high' };
    snap.workers[0] = { ...snap.workers[0]!, provider: 'droid', model: 'm-113' };
    const { sb, host, show, press } = await start(snap);
    sb.open('settings');
    const picker = () => show('terminal').get('default-model').props;
    assert.equal(picker().options.length, 64);
    assert.equal(picker().options[0].value, 'm-100');
    show('terminal').get(/^find:default-model/).props.onInput('model 113');
    assert.deepEqual(picker().options.map((o: { value: string }) => o.value), ['m-100', 'm-113']);
    picker().onSelect('m-113');
    assert.equal(picker().value, 'm-113');
    await press('roles');
    show('terminal').get('role:review').props.onSelect('droid');
    assert.equal(show('terminal').get('role-model:review').props.options.length, 64);
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    assert.equal(show('terminal').get('model:w1').props.value, 'm-113');
  });

  it('keeps the tabs in reach when Claude Code refuses a view', async () => {
    const { sb } = await start();
    sb.open('settings');
    surface = 'desktop';
    const nodes = walk(drawBroken({ sb, el, surface }, 'Select options must be 1 to 64 entries') as unknown as Drawn);
    assert.ok(nodes.some((n) => n.children.includes('Select options must be 1 to 64 entries')));
    nodes.find((n) => n.props.key === 'tab:tasks')!.props.onPress();
    assert.equal(sb.activeId, 'tasks');
  });
});

function drawnChars(screen: Screen) {
  return screen.nodes.reduce((sum, { children, props }) => {
    const words = children.reduce((n, c) => n + (typeof c === 'string' ? c.length : 0), 0);
    const fields = [props.text, props.source, props.label, props.alt, props.placeholder, props.value];
    return sum + words + fields.reduce((n, field) => n + (field?.length ?? 0), 0);
  }, 0);
}

describe('Claude Code sidebar: session budget', () => {
  async function conversation(completed = false) {
    const snap = full();
    const meta = snap.workers[0];
    if (completed) meta.status = 'completed';
    const view = await start(snap);
    const transcript: WorkerTranscript = {
      workerId: 'w1', entries: [], producedFiles: [], eventCount: 300, metrics: {},
      rounds: [{
        index: 1, prompt: { kind: 'orchestrator', text: 'Brief', ts: AT }, producedFiles: [],
        segments: Array.from({ length: 300 }, (_, i) => i % 2 === 0
          ? { kind: 'commentary', text: `segment-${i} ${'文'.repeat(1_500)}` }
          : { kind: 'activity', steps: [{ kind: 'thinking', text: `step-${i} ${'想'.repeat(20)}` }] }),
      }],
    };
    view.host.answers.app_get_worker_transcript = () => ({ structuredContent: { worker: meta, transcript, handoff: null } });
    view.sb.openSession(meta);
    await settle();
    if (completed) {
      assert.ok(!view.show().find('fold:reply:1:299'));
      view.show().press('fold:reply:1');
    }
    return { ...view, transcript };
  }

  function page(screen: Screen) {
    const chars = drawnChars(screen);
    assert.ok(chars < 100_000, `Page drew ${chars} characters`);
    screen.get(/^draft:w1/);
    screen.get('model:w1');
    return screen.nodes.flatMap(({ type, props }) => {
      const match = type === 'Markdown' ? /^segment-(\d+) /.exec(props.text) : /^fold:reply:1:(\d+)$/.exec(props.key);
      return match ? [Number(match[1])] : [];
    });
  }

  for (const completed of [false, true]) {
    const state = completed ? 'expanded completed' : 'running';
    it(`pages through all 300 ${state} segments in both directions`, async () => {
      const { show, host, sb } = await conversation(completed);
      const latest = show();
      assert.equal(page(latest).at(-1), 299);
      assert.deepEqual(page(new Screen(sb, 'desktop', 33, { rows: 28, scrollOffset: 12 })), page(latest));
      assert.ok(latest.text.includes(sb.t(completed ? 'session.messagePlaceholder' : 'session.steerPlaceholder')));
      if (!completed) latest.get('session-stop');
      const all = Array.from({ length: 300 }, (_, i) => i);
      for (const key of ['session-earlier', 'session-later']) {
        const seen = new Set<number>();
        for (let n = 0; ; n++) {
          assert.ok(n < 30, 'Paging did not reach the other end');
          const screen = show();
          for (const i of page(screen)) seen.add(i);
          if (!screen.find(key)) break;
          const before = host.redraws;
          screen.press(key);
          assert.equal(host.redraws, before + 1);
        }
        assert.deepEqual([...seen].sort((a, b) => a - b), all, key);
      }
      assert.deepEqual(page(show()), page(latest));
      assert.ok(!show().find('session-latest'));
    });

    it(`pins the visible ${state} segments across updates and follows the tail on return`, async () => {
      const { show, sb, transcript } = await conversation(completed);
      show().press('session-earlier');
      const pinned = page(show());
      assert.ok(pinned.length && !pinned.includes(299));
      const refresh = async () => {
        await sb.loadSession('w1');
        assert.deepEqual(page(show()), pinned);
      };
      transcript.rounds[0].segments.push({ kind: 'commentary', text: 'First update' });
      await refresh();
      transcript.rounds.push({
        index: 2, prompt: { kind: 'user', text: 'Continue', ts: AT }, producedFiles: [],
        segments: [{ kind: 'commentary', text: 'New round' }],
      });
      await refresh();
      show().press('session-latest');
      assert.ok(show().text.includes('New round'));
      transcript.rounds[1].segments.push({ kind: 'commentary', text: 'Newest reply' });
      await sb.loadSession('w1');
      assert.ok(show().text.includes('Newest reply'));
      page(show());
    });
  }

  it('marks oversized prose, error labels and expanded activity with an ellipsis', async () => {
    const { show, transcript } = await conversation();
    const round = transcript.rounds[0];
    const text = 'long'.repeat(60_000);
    round.segments = [{ kind: 'commentary', text }];
    assert.ok(show().nodes.some((n) => n.type === 'Markdown' && n.props.text.endsWith('…')));
    page(show());
    round.segments = [{ kind: 'error', text }];
    assert.ok(show().get('fold:reply:1:0').props.label.endsWith('…'));
    page(show());
    round.segments = [{ kind: 'activity', steps: Array.from({ length: 300 }, () => ({ kind: 'thinking', text: 'x'.repeat(900) })) }];
    show().press('fold:reply:1:0');
    assert.ok(show().text.includes('…'));
    page(show());
  });

  it('charges only visible steps and counts both the label and the child of an error button', async () => {
    const { show, transcript } = await conversation();
    const round = transcript.rounds[0];
    round.segments = Array.from({ length: 80 }, () => ({
      kind: 'activity', steps: Array.from({ length: 10 }, () => ({ kind: 'thinking', text: 'x'.repeat(900) })),
    }));
    assert.equal(page(show()).length, 80);
    for (let i = 79; i >= 76; i--) show().press(`fold:reply:1:${i}`);
    assert.ok(page(show()).length < 10);
    round.segments = Array.from({ length: 20 }, () => ({ kind: 'error', text: 'e'.repeat(4_000) }));
    assert.equal(page(show()).length, 4);
  });

  it('chooses each orchestrator logo by its own host and defaults to Antigravity', async () => {
    const { transcript, show } = await conversation(true);
    transcript.rounds = ['claude-code', 'codex', 'grok-bot', 'antigravity', undefined, 'future'].map((host, i) => ({
      index: i + 1, prompt: { kind: 'orchestrator', text: 'Brief', host: host as 'claude-code' | 'codex' | 'grok-bot' | 'antigravity' | undefined },
      segments: [], producedFiles: [],
    }));
    const logos = show().nodes.filter((n) => n.type === 'Svg' && ['Claude Code', 'Codex Desktop', 'Grok Bot', 'Antigravity'].includes(n.props.alt));
    assert.deepEqual(logos.map((n) => n.props.alt), ['Claude Code', 'Codex Desktop', 'Grok Bot', 'Antigravity', 'Antigravity', 'Antigravity']);
    const brands = ['claude', 'codex', 'grok', 'antigravity', 'antigravity', 'antigravity'] as const;
    assert.deepEqual(logos.map((n) => n.props.source), brands.map(brand => brandSvg(brand)));
    assert.notEqual(brandSvg('grok'), brandSvg('antigravity'));
    assert.ok(!show('terminal').nodes.some((n) => n.type === 'Svg'));
  });

  it('fades whole lines of folded Markdown below menus and above the expand button', async () => {
    const { show, transcript } = await conversation(true);
    const round = transcript.rounds[0]!;
    round.segments = [];
    const fade = (screen: Screen) => screen.nodes.find((n) => n.props.source?.includes('id="fade"'));
    for (const [prefix, height] of [['', 108], ['Intro\n\n', 114], ['# Title\n\n', 135]] as const) {
      round.prompt.text = prefix + (prefix ? '- one\n' : 'one\n').repeat(10);
      const screen = show();
      const gradient = fade(screen)!;
      assert.match(gradient.props.source, /width="100%".*height="24"/);
      assert.match(gradient.props.source, /#fff.*prefers-color-scheme:dark.*#191919/);
      assert.match(gradient.props.source, /linearGradient.*stop-opacity="0".*offset="0\.875" stop-opacity="1"/);
      const band = screen.parent(gradient);
      const body = screen.parent(band);
      const clip = body.children[0] as Drawn;
      assert.equal(clip.props.height * 20, height);
      assert.equal(clip.props.overflow, 'hidden');
      assert.equal(band.props.marginTop * 10, -24);
      assert.ok(!walk(body).some((n) => n.props.position === 'absolute'));
      assert.ok(!walk(body).includes(screen.get('prompt:1')));
      screen.press('prompt:1');
      assert.equal(fade(show()), undefined);
      show().press('prompt:1');
    }
    round.prompt.text = 'Short';
    assert.equal(fade(show()), undefined);
    assert.equal(show().find('prompt:1'), undefined);
    round.prompt.text = 'long '.repeat(100);
    for (const surface of ['terminal', 'vscode']) {
      assert.equal(fade(show(surface)), undefined);
      assert.ok(show(surface).nodes.some((n) => n.props.maxLines === 5));
    }
  });

  for (const host of [undefined, 'claude-code', 'antigravity'] as const) it(`charges the logo and gradient to the page for ${host}`, async () => {
    const { show, transcript } = await conversation(true);
    transcript.rounds = Array.from({ length: 60 }, (_, i) => ({
      index: i + 1, prompt: { kind: 'orchestrator', host, text: 'x'.repeat(500) }, segments: [], producedFiles: [],
    }));
    let seen = 0;
    for (;;) {
      const screen = show();
      const fades = screen.nodes.filter((n) => n.props.source?.includes('id="fade"'));
      assert.ok(fades.length > 0);
      const perBrief = 500 + brandSvg(host === 'claude-code' ? 'claude' : 'antigravity').length + fades[0]!.props.source.length + 128;
      const remaining = 60 - seen;
      assert.equal(fades.length, Math.min(remaining, Math.floor(40_000 / perBrief)));
      seen += fades.length;
      if (!screen.find('session-earlier')) break;
      screen.press('session-earlier');
    }
    assert.equal(seen, 60);
  });

  it('budgets repeated Droid logos across rounds and uses clipped Markdown lengths', async () => {
    const { sb, show, transcript } = await conversation();
    sb.snapshot.workers[0].provider = 'droid';
    transcript.rounds = Array.from({ length: 25 }, (_, i) => ({
      index: i + 1, prompt: { kind: 'user', text: 'Continue' }, producedFiles: [],
      segments: [{ kind: 'commentary', text: `round-${i}` }],
    }));
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const screen = show();
      page(screen);
      for (const match of screen.text.matchAll(/round-\d+/g)) seen.add(match[0]);
      if (!screen.find('session-earlier')) break;
      screen.press('session-earlier');
    }
    assert.equal(seen.size, 25);
    show().press('session-latest');
    transcript.rounds = transcript.rounds.slice(0, 2);
    for (const round of transcript.rounds) round.segments = [{ kind: 'conclusion', text: 'y'.repeat(80_000) }];
    assert.equal(show().nodes.filter((n) => n.props.text?.endsWith('…')).length, 2);
    page(show());
  });

  it('pages through the expanded brief, receipt checks and produced files', async () => {
    const { sb, show, transcript } = await conversation(true);
    const round = transcript.rounds[0];
    round.prompt.text = 'Brief'.repeat(6_000);
    round.segments = [];
    round.producedFiles = Array.from({ length: 100 }, (_, i) => ({
      name: `file-${i}`, relativePath: `${'path/'.repeat(200)}file-${i}`, absPath: `/file-${i}`, kind: 'created', ext: '',
    }));
    const session = sb.sessions.get('w1')!;
    const commandsRun = Array.from({ length: 20 }, (_, i) => ({
      command: `check-${i} ${'x'.repeat(8_000)}`, exitCode: 0, observation: 'ok',
    }));
    session.handoff = {
      ...HANDOFF, successState: 'partial', workerId: 'w1',
      handoff: { ...HANDOFF.handoff, verification: { commandsRun }, discoveredIssues: [] },
    };
    show().press('prompt:1');
    show().press('reply:1:receipt');
    show().press('reply:1:files');
    const checks = new Set<string>();
    const files = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const screen = show();
      page(screen);
      for (const match of screen.text.matchAll(/check-\d+/g)) checks.add(match[0]);
      for (const node of screen.nodes) if (node.props.key?.startsWith('reply:1:file:')) files.add(node.props.key);
      if (!screen.find('session-earlier')) break;
      screen.press('session-earlier');
    }
    assert.equal(checks.size, commandsRun.length);
    assert.equal(files.size, round.producedFiles.length);
    assert.ok(show().nodes.some((n) => n.props.text === round.prompt.text.slice(0, 12_000) + '…'));
  });

  it('keeps a short reply and its timeline nested on all surfaces', async () => {
    const { sb, show, host } = await start();
    sb.openSession(host.snapshot.workers[1]);
    await settle();
    for (const id of ['reply:1', 'reply:1:0', 'reply:1:1', 'reply:1:files', 'reply:2:receipt']) sb.sessions.get('w2')!.open.add(id);
    for (const on of ['desktop', 'terminal', 'vscode']) {
      const screen = show(on);
      const prose = screen.nodes.find((n) => n.props.text === 'Finished **it**')!;
      const reply = screen.parent(prose);
      assert.equal(reply.children.indexOf(prose), 2);
      assert.equal(reply.props.rowGap, on === 'desktop' ? 0.5 : 'xs');
      assert.ok(walk(reply.children[1]).includes(screen.get('fold:reply:1:0')));
      assert.ok(walk(reply).includes(screen.get('reply:1:files')));
      assert.ok(!screen.find('session-earlier'));
    }
  });
});

describe('Claude Code sidebar: tab bar', () => {
  it('lists every view behind the plus button and closes the menu on a pick', async () => {
    const { sb, show, press } = await start();
    assert.equal(show().find('open:prs'), undefined);
    await press('tab-menu');
    for (const id of ['tasks', 'agents', 'prs', 'files', 'inbox', 'settings']) assert.ok(show().find(`open:${id}`), id);
    await press('open:files');
    assert.equal(sb.activeId, 'files');
    assert.equal(show().find('open:files'), undefined);
  });

  it('keeps the active title and close target outside the scrolling tabs', async () => {
    const { sb } = await start();
    sb.openSession(sb.snapshot.workers[1]!);
    const title = '打磨弹窗收回、渐隐和输入框';
    sb.openSession({ ...sb.snapshot.workers[0]!, title });
    await settle();
    for (const width of [50, 33]) {
      const screen = new Screen(sb, 'desktop', width);
      const close = screen.get('close:agent:w1');
      const label = screen.nodes.find((n) => n.children.includes(title))!;
      assert.equal(label.props.wrap, 'truncate-end');
      assert.equal(screen.parent(label).props.minWidth, 0);
      const track = screen.nodes.find((n) => n.props.overflowX === 'scroll');
      if (width === 33) {
        assert.ok(track && walk(track).includes(screen.get('tab:agent:w2')));
        assert.ok(!walk(track).includes(screen.get('tab-menu')));
      }
      assert.ok(!track || (!walk(track).includes(close) && !walk(track).includes(label)));
      const group = screen.nodes.filter((n) => walk(n).includes(close) && walk(n).includes(label)).at(-1)!;
      assert.equal((group.children.at(-1) as Drawn).props.flexShrink, 0);
    }
    new Screen(sb, 'desktop', 33).press('close:agent:w1');
    assert.ok(!sb.tabs.some((tab) => tab.id === 'agent:w1'));
  });

  it('names only the open tab once there are many', async () => {
    const { sb, show } = await start();
    sb.open('files');
    sb.open('settings');
    const words = (key: string) => walk(show().get(key)).flatMap((n) => n.children).filter((c) => typeof c === 'string');
    assert.ok(show().text.split('\n').includes('Settings'));
    assert.deepEqual(words('tab:tasks'), []);
    assert.equal(show().get('tab:tasks').props.label, 'Tasks');
  });

  it('never leaves a frame with the padding that Claude Code adds to a border', async () => {
    const { sb, show } = await start();
    for (const tab of ['tasks', 'agents', 'inbox', 'settings'] as const) {
      sb.open(tab);
      for (const { type, props } of show().nodes) {
        if (type !== 'Box' || !props.borderStyle) continue;
        assert.ok(props.padding !== undefined || props.paddingY !== undefined);
      }
    }
  });

  it('speaks the language of the machine, which the mod itself cannot see', async () => {
    const snap = full();
    snap.systemLocale = 'zh-Hans-CN';
    const { sb } = await start(snap);
    assert.equal(sb.t('tab.tasks'), '任务');
  });
});

describe('Claude Code sidebar: launcher', () => {
  it('stands in for the pane only while the project uses Workstream and the pane is not on screen', async () => {
    const { sb } = await start();
    assert.equal(sb.launcherShown, true);
    sb.setPlaced(true);
    assert.equal(sb.launcherShown, false);
    sb.setPlaced(false);
    sb.launcherDismissed = true;
    assert.equal(sb.launcherShown, false);
    const raw = project();
    raw.state.initialized = false;
    assert.equal((await start(raw)).sb.launcherShown, false);
  });

  it('shows what waits, opens on a press and can be put away', async () => {
    const { sb } = await start();
    let opened = 0;
    for (const on of ['desktop', 'terminal', 'vscode']) {
      surface = on;
      const nodes = walk(drawLauncher({ sb, el, surface }, () => { opened += 1; }) as unknown as Drawn);
      assert.ok(nodes.some((n) => n.children.includes('Inbox 3')));
      nodes.find((n) => n.props.key === 'launcher-open')!.props.onPress();
      nodes.find((n) => n.props.key === 'launcher-dismiss')!.props.onPress();
    }
    assert.equal(opened, 3);
    assert.equal(sb.launcherDismissed, true);
  });
});

describe('Claude Code sidebar: project', () => {
  it('redraws only for a poll that brought something new, and names the bound project', async () => {
    const { sb, host } = await start();
    const before = host.redraws;
    await sb.tick(0);
    assert.equal(host.redraws, before);
    host.snapshot.tasks[0]!.title = 'Changed';
    await sb.tick(0);
    assert.equal(host.redraws, before + 1);
    assert.deepEqual(host.of('app_get_snapshot').map((a) => a.workspaceRoot), [undefined, ROOT, ROOT]);
  });

  it('drops a response that a later one has overtaken', async () => {
    const { sb, host } = await start();
    let release = () => {};
    const old = structuredClone(host.snapshot);
    host.answers.app_get_snapshot = () => new Promise((resolve) => { release = () => resolve({ structuredContent: old }); });
    const slow = sb.refresh();
    delete host.answers.app_get_snapshot;
    host.snapshot.state.title = 'Newer';
    await sb.refresh();
    release();
    await slow;
    assert.equal(sb.snapshot.state.title, 'Newer');
  });

  it('offers to initialize, and asks for nothing else first', async () => {
    const raw = project();
    raw.state.initialized = false;
    const { host, show, press, sb } = await start(raw);
    assert.equal(show().find(/^tasks-search/), undefined);
    host.snapshot = project();
    await press('gate-init');
    assert.deepEqual(host.of('app_init_workstream'), [{ workspaceRoot: ROOT }]);
    assert.equal(sb.snapshot.state.initialized, true);
    assert.ok(show().find(/^tasks-search/));
  });

  it('stays disconnected until a project is picked', async () => {
    const snap = full();
    snap.knownProjects = [{ workspaceRoot: ROOT, title: 'App', lastOpenedAt: AT, taskCount: 1, runningWorkerCount: 0 }];
    const { host, press, sb, show } = await start(snap);
    sb.open('settings');
    await press('disconnect');
    await sb.tick(0);
    assert.equal(sb.snapshot.state.workspaceRoot, '');
    assert.ok(show().find('gate-connect'));
    await press(`known:${ROOT}`);
    assert.equal(sb.snapshot.state.workspaceRoot, ROOT);
    assert.deepEqual(host.of('app_get_snapshot').at(-1), { workspaceRoot: ROOT });
  });

  it('drops the tabs of one project when it moves to another', async () => {
    const { host, sb } = await start();
    const at = (workspaceRoot: string) => ({ ...full(), state: { ...full().state, workspaceRoot } });
    host.answers.app_get_snapshot = ({ workspaceRoot }) => ({ structuredContent: at(workspaceRoot ?? ROOT) });
    const session = () => sb.openSession(host.snapshot.workers[0]!);

    session();
    await sb.bind('/work/other');
    assert.equal(sb.snapshot.state.workspaceRoot, '/work/other');
    assert.equal(sb.sessions.size, 0);

    session();
    await sb.connect();
    assert.equal(sb.snapshot.state.workspaceRoot, ROOT);
    assert.equal(sb.sessions.size, 0);
    assert.equal(sb.activeId, 'tasks');

    session();
    await sb.connect();
    assert.equal(sb.sessions.size, 1, 'The same project keeps its tabs');
  });

  it('scopes a reconnect to another workstream before restoring answers or sessions', async () => {
    const streams = (activeId: string) => [
      {
        id: 'ws_default', name: 'Default', createdAt: AT, updatedAt: AT, active: activeId === 'ws_default',
        incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 1,
      },
      {
        id: 'ws_feature', name: 'Feature', createdAt: AT, updatedAt: AT, active: activeId === 'ws_feature',
        incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 0,
      },
    ];
    const first = full();
    first.workstreams = streams('ws_default');
    const { host, sb } = await start(first);
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    await sb.answer(sb.snapshot.pendingQuestions[0]!, [
      { header: 'Scope', question: 'Question q1?', answer: 'Large' },
    ]);
    assert.equal(sb.buffered.length, 1);
    assert.equal(host.said.length, 0);

    const next = full();
    next.workstream = { id: 'ws_feature', name: 'Feature' };
    next.workstreams = streams('ws_feature');
    next.pendingQuestions = [];
    host.snapshot = next;
    await sb.connect();
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(sb.buffered.length, 0);
    assert.equal(sb.sessions.size, 0);
    assert.equal(sb.tabs.some((tab) => tab.kind === 'session'), false);
    assert.equal(host.said.length, 0);
  });

  it('cleans up a reconnect when a timer poll returns the next workstream first', async () => {
    const streams = (activeId: string) => [
      {
        id: 'ws_default', name: 'Default', createdAt: AT, updatedAt: AT, active: activeId === 'ws_default',
        incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 1,
      },
      {
        id: 'ws_feature', name: 'Feature', createdAt: AT, updatedAt: AT, active: activeId === 'ws_feature',
        incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 0,
      },
    ];
    const first = full();
    first.workstreams = streams('ws_default');
    const { host, sb } = await start(first);
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    await sb.answer(sb.snapshot.pendingQuestions[0]!, [
      { header: 'Scope', question: 'Question q1?', answer: 'Large' },
    ]);
    assert.equal(sb.buffered.length, 1);

    const next = full();
    next.workstream = { id: 'ws_feature', name: 'Feature' };
    next.workstreams = streams('ws_feature');
    next.pendingQuestions = [];
    let resolveConnect: ((value: ToolResult) => void) | undefined;
    let calls = 0;
    host.answers.app_get_snapshot = () => {
      calls += 1;
      if (calls === 1) return new Promise<ToolResult>((resolve) => { resolveConnect = resolve; });
      return { structuredContent: structuredClone(next) };
    };
    const connecting = sb.connect();
    await settle();
    assert.ok(resolveConnect);
    await sb.tick(0);
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(sb.buffered.length, 0);
    assert.equal(sb.sessions.size, 0);
    assert.equal(sb.tabs.some((tab) => tab.kind === 'session'), false);
    assert.equal(host.said.length, 0);

    resolveConnect({ structuredContent: structuredClone(next) });
    await connecting;
    await settle();
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(sb.buffered.length, 0);
    assert.equal(sb.sessions.size, 0);
    assert.equal(host.said.length, 0);
  });
});

describe('Claude Code sidebar: tasks', () => {
  it('does not poll GitHub Projects or draw a sync indicator', async () => {
    const snap = project();
    snap.state.taskSource = 'github_project';
    snap.state.githubProject = {
      ...snap.state.githubProject, enabled: true, syncing: true, owner: 'org', repo: 'r', projectNumber: 11, projectTitle: 'Board',
    };
    const { host, sb, show } = await start(snap);
    await sb.tick(Date.now());
    assert.doesNotMatch(show().text, /Syncing|Sync now|GitHub Project|Task source/i);
    assert.equal(host.of('app_trigger_github_sync').length, 0);
    assert.equal(host.of('app_list_github_projects').length, 0);
    assert.equal(host.of('app_bind_github_project').length, 0);
    assert.equal(host.of('app_unbind_github_project').length, 0);
  });

  it('filters by status but offers no status editor on any surface', async () => {
    const { sb, show, press } = await start();
    show().get(/^tasks-search/).props.onInput('task-3');
    assert.match(show().text, /Title of TASK-3/);
    assert.doesNotMatch(show().text, /Title of TASK-2/);
    show().get(/^tasks-search/).props.onSubmit('');
    await press('filter');
    await press('filter-status:in_progress');
    assert.ok(show().find('task:TASK-2'));
    assert.equal(show().find('task:TASK-3'), undefined);

    await press('task:TASK-2');
    sb.closeFloating();
    sb.tasks.statuses = [];
    sb.tasks.expanded.add('TASK-1');
    for (const target of ['desktop', 'terminal', 'vscode']) {
      sb.tasks.view = 'list';
      const list = show(target);
      list.get('doc:TASK-1:1');
      assert.equal(list.find(/^status:/), undefined);
      sb.tasks.view = 'board';
      const board = show(target);
      board.get('card-worker:TASK-2');
      assert.equal(board.find(/^status:/), undefined);
      assert.equal(board.nodes.some(n => n.props.overflowX === 'scroll'), target === 'desktop');
    }
  });

  it('keeps what the person typed while polls redraw the field', async () => {
    const { sb, show } = await start();
    const field = () => show().get(/^tasks-search/).props;
    const { key, value } = field();
    field().onInput('abc');
    await sb.tick(0);
    assert.deepEqual([field().key, field().value], [key, value]);
    sb.select('agents');
    sb.select('tasks');
    assert.equal(field().value, 'abc');
  });

  it('calls tasks on a board by their Issue, on screen and to the Orchestrator', async () => {
    const snap = full();
    snap.state.taskSource = 'github_project';
    snap.state.githubProject = { ...snap.state.githubProject, enabled: true, owner: 'org', repo: 'r' };
    snap.tasks.find(({ id }) => id === 'TASK-1')!.githubIssue = { owner: 'org', repo: 'r', number: 188, url: 'https://github.com/org/r/issues/188' };
    const { host, press, sb, show } = await start(snap);
    const texts = () => JSON.stringify(show().tree ?? show());
    for (const tab of ['tasks', 'inbox', 'agents'] as const) {
      sb.select(tab);
      assert.doesNotMatch(texts(), /TASK-1\b(?!")/, tab);
    }
    sb.select('tasks');
    assert.match(texts(), /TASK-188/);
    sb.select('agents');
    await press('agent-menu:w2');
    await press('agent-report:w2');
    assert.match(host.said[0]!.text, /^\[Workstream Worker completed\] `TASK-188` — w2 /);
  });

});

describe('Claude Code sidebar: inbox', () => {
  it('buffers answers and sends them as one turn in the words of the user', async () => {
    const { host, press, sb, show } = await start();
    sb.select('inbox');
    assert.equal(show().get('option:q1:0:1').props.hotkey, '2');
    await press('option:q1:0:1');
    host.snapshot.pendingQuestions[0]!.status = 'answered';
    await press('submit:q1');
    assert.deepEqual(host.of('app_answer_question')[0]!.answers, [{ header: 'Scope', question: 'Question q1?', answer: 'Large' }]);
    assert.equal(host.said.length, 0);
    host.snapshot.pendingQuestions[1]!.status = 'answered';
    await press('submit:q2');
    assert.deepEqual(host.said, [
      { from: 'user', text: '[Answered 2 Inbox Decisions]\n1. `TASK-1` · Scope: Large\n2. `TASK-1` · Scope: Small (Recommended)' },
    ]);
  });

  it('keeps refused answers for "Send now" without trying again by itself', async () => {
    const snap = full();
    snap.pendingQuestions = [question('q1')];
    const { host, press, sb, show } = await start(snap);
    sb.select('inbox');
    host.refuse = 'the session was stopped';
    host.snapshot.pendingQuestions[0]!.status = 'answered';
    show().get(/^custom:q1:0/).props.onSubmit('My own words');
    await settle();
    await sb.tick(0);
    assert.equal(host.toasts.filter((t) => t === 'the session was stopped').length, 1);
    assert.equal(sb.buffered.length, 1);
    host.refuse = null;
    await press('inbox-send');
    assert.deepEqual(host.said.map((s) => s.text), ['[Answered AskUser q1 for `TASK-1`]\n- Scope: My own words']);
    assert.equal(sb.buffered.length, 0);
  });

  const mergeCard = question('q1', {
    questions: [{
      header: 'Merge', question: 'Merge PR #7?', context: '', options: ['Merge PR #7 (Recommended)', 'Hold'],
      mergeAction: { optionIndex: 0, repo: 'o/r', prNumbers: [7] },
    }],
  });
  const mergeSnapshot = () => {
    const snap = full();
    snap.pendingQuestions = [structuredClone(mergeCard)];
    snap.capabilities = { hasGitRepo: true, hasGitWorktree: true, defaultBranch: 'main', hasGitHubRemote: true, githubOrigin: 'o/r' };
    return snap;
  };

  it('delivers an approved merge itself, once', async () => {
    const { host, sb, show } = await start(mergeSnapshot());
    sb.select('inbox');
    assert.equal(show().get('submit:q1').props.label, 'Merge & Verify');
    let finish = () => {};
    host.answers.app_merge_and_verify = () => new Promise((resolve) => {
      finish = () => resolve({ structuredContent: { ok: true, mergedPrs: [7], cleanedTaskIds: [], verifyResults: [] } });
    });
    const screen = show();
    screen.press('submit:q1');
    screen.press('submit:q1');
    await settle();
    assert.equal(show().find('submit:q1'), undefined, 'No second press while it merges');
    finish();
    await settle();
    const [call, ...more] = host.of('app_merge_and_verify');
    assert.equal(more.length, 0);
    assert.deepEqual([call!.prNumbers, call!.expectedRepo, call!.method, call!.questionSetId], [[7], 'o/r', 'squash', 'q1']);
    assert.equal(host.said.length, 0);
    assert.ok(host.toasts.includes('Merged & verified #7'));
  });

  it('hands a failed merge to the Orchestrator and closes the card', async () => {
    const { host, sb, press } = await start(mergeSnapshot());
    sb.select('inbox');
    host.answers.app_merge_and_verify = () => ({
      structuredContent: { ok: false, mergedPrs: [], cleanedTaskIds: [], verifyResults: [{ command: 'pnpm test', exitCode: 1, summary: '' }] },
    });
    await press('submit:q1');
    assert.equal(host.of('app_answer_question').length, 1);
    assert.deepEqual(host.said, [
      { from: 'sidebar', text: '[Workstream] Auto-merge failed for #7: pnpm test exited 1. Please inspect and resolve.' },
    ]);
    assert.equal(sb.mergingSetId, null);
  });
});

describe('Claude Code sidebar: workers', () => {
  it('marks a worker reported only once the turn has started', async () => {
    const { host, sb, press } = await start();
    sb.select('agents');
    await press('agent-menu:w2');
    host.refuse = 'the session was stopped';
    await press('agent-report:w2');
    assert.equal(host.of('app_ack_worker_event').length, 0);
    host.refuse = null;
    await press('agent-menu:w2');
    await press('agent-report:w2');
    assert.match(host.said[0]!.text, /^\[Workstream Worker completed\] `TASK-1` — w2 /);
    assert.deepEqual(host.of('app_ack_worker_event'), [{ workerId: 'w2', finishedAt: AT, workspaceRoot: ROOT }]);
  });

  it('follows a running worker and leaves a finished one alone', async () => {
    const { host, sb } = await start();
    const loads = () => host.of('app_get_worker_transcript').length;
    for (const [i, expected] of [[0, 1], [1, 0]] as const) {
      sb.openSession(host.snapshot.workers[i]!);
      await settle();
      const before = { loads: loads(), redraws: host.redraws };
      await sb.tick(0);
      assert.deepEqual({ loads: loads() - before.loads, redraws: host.redraws - before.redraws }, { loads: expected, redraws: expected });
    }
  });

  it('跟随 Codex 会话档位，刷新和发送失败保留选择，可切回默认，其他 CLI 隐藏档位', async () => {
    const { host, sb, show } = await start();
    const worker = host.snapshot.workers[0]!;
    worker.serviceTier = 'fast';
    sb.openSession(worker);
    await settle();
    const tier = () => show('terminal').get('tier:w1').props;
    assert.equal(tier().value, 'fast');
    show().press('tier:w1');
    show().press('pick:tier:w1:flex');
    await sb.loadSession('w1');
    assert.equal(tier().value, 'flex');
    host.answers.app_send_worker_message = () => ({ isError: true });
    await sb.sendToWorker('w1', '继续');
    assert.equal(tier().value, 'flex');
    assert.equal(host.of('app_send_worker_message').at(-1)?.serviceTier, 'flex');
    delete host.answers.app_send_worker_message;
    tier().onSelect('inherit');
    assert.equal(tier().value, 'inherit');
    delete worker.serviceTier;
    await sb.sendToWorker('w1', '重试');
    assert.equal(host.of('app_send_worker_message').at(-1)?.serviceTier, null);
    worker.serviceTier = 'ultrafast';
    await sb.loadSession('w1');
    assert.equal(tier().value, 'ultrafast');
    const other = host.snapshot.workers[1]!;
    other.provider = 'droid';
    sb.openSession(other);
    await settle();
    assert.equal(show().find(/^tier:/), undefined);
    await sb.sendToWorker(other.workerId, '继续');
    assert.ok(!('serviceTier' in host.of('app_send_worker_message').at(-1)!));
  });

  it('会话读取失败时采用发送回执的默认档位，并保留发送期间的新选择', async () => {
    const { host, sb, show } = await start();
    const worker = host.snapshot.workers[0]!;
    worker.serviceTier = 'fast';
    sb.openSession(worker);
    await settle();
    const session = sb.sessions.get('w1')!;
    const tier = () => show('terminal').get('tier:w1').props;
    host.answers.app_get_worker_transcript = () => ({ isError: true });
    host.answers.app_send_worker_message = ({ serviceTier }) => {
      const confirmed = { ...worker };
      if (serviceTier === null) delete confirmed.serviceTier;
      else confirmed.serviceTier = serviceTier;
      return { structuredContent: { worker: confirmed } };
    };
    tier().onSelect('inherit');
    await sb.sendToWorker('w1', '重置');
    assert.equal(host.of('app_send_worker_message').at(-1)?.serviceTier, null);
    assert.equal(session.error, null);
    assert.equal(session.tierDraft, undefined);
    assert.equal(tier().value, 'inherit');

    tier().onSelect('flex');
    const pending = sb.sendToWorker('w1', '切换');
    tier().onSelect('ultrafast');
    await pending;
    assert.equal(session.worker?.serviceTier, 'flex');
    assert.equal(tier().value, 'ultrafast');
  });

  it('messages a worker, and puts the draft back when that fails', async () => {
    const { host, sb, show } = await start();
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    const draft = () => show().get(/^draft:w1/).props;
    // A worker at rest shows where to send, and has nothing to press there until there is text.
    host.snapshot.workers[0]!.status = 'completed';
    sb.sessions.get('w1')!.worker = { ...host.snapshot.workers[0]! };
    assert.equal(show().find('session-send'), undefined);
    assert.ok(show().text.split('\n').includes('↑'));
    host.snapshot.workers[0]!.status = 'running';
    sb.sessions.get('w1')!.worker = { ...host.snapshot.workers[0]! };
    draft().onInput('Use tabs');
    assert.equal(show().find('session-stop'), undefined);
    host.answers.app_send_worker_message = () => ({ isError: true, content: [{ type: 'text', text: 'Writing workers run one at a time' }] });
    draft().onSubmit('Use tabs');
    await settle();
    assert.equal(draft().value, 'Use tabs');
    assert.match(show().text, /Another worker is writing/);
    delete host.answers.app_send_worker_message;
    show().press('session-send');
    await settle();
    assert.deepEqual(host.of('app_send_worker_message').at(-1), {
      workerId: 'w1', message: 'Use tabs', model: 'm1', reasoningEffort: 'high', workspaceRoot: ROOT,
    });
    assert.equal(draft().value, '');
    show().press('close:agent:w1');
    assert.equal(sb.activeId, 'inbox');
    assert.equal(sb.sessions.size, 0);
  });

});

describe('Claude Code sidebar: PRs and settings', () => {
  it('merges only what the server confirms', async () => {
    const { host, sb, show, press } = await start();
    sb.open('prs');
    await settle();
    assert.equal(show().find('merge:6'), undefined);
    show('terminal').get('method:7').props.onSelect('rebase');
    await press('merge:7');
    assert.match(show().text, /Merge not confirmed/);
    assert.deepEqual(host.of('app_merge_pr'), [
      { prNumber: 7, method: 'rebase', deleteBranch: true, expectedRepo: 'o/r', expectedHeadOid: 'a'.repeat(40), workspaceRoot: ROOT },
    ]);
  });

  it('draws no Projects v2 binding, task source or sync controls in settings', async () => {
    const snap = project();
    snap.state.taskSource = 'github_project';
    snap.state.githubProject = {
      ...snap.state.githubProject, enabled: true, owner: 'org', repo: 'r', projectNumber: 11,
      projectTitle: 'Board', lastSyncedAt: AT,
    };
    const { host, sb, show } = await start(snap);
    sb.open('settings');
    await settle();
    const text = show().text;
    for (const forbidden of [/Task source/i, /GitHub mode/i, /Bind Project/i, /Unbind/i, /Auto-sync/i, /GitHub Project sync/i, /GitHub Projects/i]) {
      assert.doesNotMatch(text, forbidden);
    }
    assert.equal(host.of('app_list_github_projects').length, 0);
    assert.equal(host.of('app_trigger_github_sync').length, 0);
    assert.equal(host.of('app_bind_github_project').length, 0);
    assert.equal(host.of('app_unbind_github_project').length, 0);
    assert.equal(host.of('app_switch_workstream').length, 0);
  });

  it('lists every workstream in settings with its active marker and counts', async () => {
    const snap = project({
      workstreams: [
        {
          id: 'ws_default', name: 'Default', description: 'Main work', createdAt: AT, updatedAt: AT, active: true,
          incompleteTasks: 2, completedTasks: 1, totalTasks: 3, runningWorkers: 1,
        },
        {
          id: 'ws_feature', name: 'Feature', description: 'Feature work', createdAt: AT, updatedAt: AT, active: false,
          incompleteTasks: 4, completedTasks: 2, totalTasks: 6, runningWorkers: 2,
        },
      ],
    });
    const { host, sb, show, press } = await start(snap);
    sb.open('settings');
    await settle();
    const text = show().text;
    assert.match(text, /Default/);
    assert.match(text, /Main work/);
    assert.match(text, /Feature/);
    assert.match(text, /Feature work/);
    assert.match(text, /Tasks 2\/3 · Agents 1/);
    assert.match(text, /Tasks 4\/6 · Agents 2/);
    assert.ok(show().get('settings-ws:switch:ws_default'));
    assert.ok(show().get('settings-ws:switch:ws_feature'));
    const activeRow = walk(show().get('settings-ws:switch:ws_default'));
    assert.ok(activeRow.some((n) => n.children.includes('active')));
    assert.ok(show().get('settings-ws:new'));
    await press('settings-ws:switch:ws_feature');
    assert.deepEqual(host.of('app_switch_workstream'), [{ workstreamId: 'ws_feature', workspaceRoot: ROOT }]);
    assert.equal(sb.snapshot.workstream?.name, 'Feature');
  });

  it('switches workstreams from the top bar and updates the current name', async () => {
    const snap = project({
      workstreams: [
        {
          id: 'ws_default', name: 'Default', description: 'Main work', createdAt: AT, updatedAt: AT, active: true,
          incompleteTasks: 2, completedTasks: 1, totalTasks: 3, runningWorkers: 0,
        },
        {
          id: 'ws_feature', name: 'Feature', description: 'Feature work', createdAt: AT, updatedAt: AT, active: false,
          incompleteTasks: 4, completedTasks: 2, totalTasks: 6, runningWorkers: 0,
        },
      ],
    });
    const { host, sb, show, press } = await start(snap);
    assert.match(show().get('wsbar:trigger').props.label, /Default/);
    await press('wsbar:trigger');
    assert.equal(sb.workstreamOpen, true);
    assert.ok(show().get('wsbar:switch:ws_feature'));
    assert.ok(show().get('close-floating'));
    await press('wsbar:switch:ws_feature');
    assert.deepEqual(host.of('app_switch_workstream'), [{ workstreamId: 'ws_feature', workspaceRoot: ROOT }]);
    assert.equal(sb.snapshot.workstream?.name, 'Feature');
    assert.equal(sb.workstreamOpen, false);
    assert.match(show().get('wsbar:trigger').props.label, /Feature/);
    assert.ok(host.toasts.some((toast) => toast.includes('Feature')));
  });

  it('refuses to switch while a workstream is busy and stays on the current one', async () => {
    const snap = project({
      workstreams: [
        {
          id: 'ws_default', name: 'Default', createdAt: AT, updatedAt: AT, active: true,
          incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 1,
        },
        {
          id: 'ws_feature', name: 'Feature', createdAt: AT, updatedAt: AT, active: false,
          incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
        },
      ],
    });
    const error = 'Cannot switch workstreams while "Default" has running or pending workers: w1 (TASK-1, running). Wait for them to finish or stop them with interrupt_worker, then retry.';
    const { host, sb, show, press } = await start(snap);
    host.answers.app_switch_workstream = () => ({ isError: true, content: [{ type: 'text', text: error }] });
    await press('wsbar:trigger');
    await press('wsbar:switch:ws_feature');
    assert.match(show().text, /This workstream still has running or pending workers\. Finish or stop them before switching\./);
    assert.equal(sb.snapshot.workstream?.name, 'Default');
    assert.equal(sb.workstreamOpen, true);
    assert.match(show().get('wsbar:trigger').props.label, /Default/);
  });

  it('creates a workstream from the form and activates it', async () => {
    const { host, sb, show, press } = await start();
    await press('wsbar:new');
    assert.equal(sb.workstreamOpen, true);
    assert.equal(sb.settings.creatingWorkstream, true);
    const name = /^wsbar:name/;
    const description = /^wsbar:description/;
    show().get(name).props.onInput('Release');
    show().get(description).props.onInput('Ship v1');
    await press('wsbar:create');
    assert.deepEqual(host.of('app_create_workstream'), [
      { name: 'Release', description: 'Ship v1', activate: true, workspaceRoot: ROOT },
    ]);
    assert.equal(sb.snapshot.workstream?.name, 'Release');
    assert.equal(sb.workstreamOpen, false);
    assert.equal(sb.settings.creatingWorkstream, false);
    assert.match(show().get('wsbar:trigger').props.label, /Release/);
  });

  it('can create a workstream without opening it when the activate option is unchecked', async () => {
    const { host, sb, show, press } = await start();
    await press('wsbar:new');
    assert.equal(sb.settings.newWorkstreamActivate, true);
    await press('wsbar:activate');
    assert.equal(sb.settings.newWorkstreamActivate, false);
    show().get(/^wsbar:name/).props.onInput('Later');
    await press('wsbar:create');
    assert.deepEqual(host.of('app_create_workstream'), [
      { name: 'Later', activate: false, workspaceRoot: ROOT },
    ]);
    assert.equal(sb.snapshot.workstream?.name, 'Default');
    assert.equal(sb.snapshot.workstreams?.some((stream) => stream.name === 'Later'), true);
    assert.equal(sb.workstreamOpen, false);
  });

  it('validates empty and duplicate workstream names before creating', async () => {
    const { host, sb, show, press } = await start();
    await press('wsbar:new');
    await press('wsbar:create');
    assert.equal(show().text.includes('Enter a workstream name.'), true);
    assert.equal(host.of('app_create_workstream').length, 0);
    show().get(/^wsbar:name/).props.onInput('default');
    await press('wsbar:create');
    assert.ok(show().text.includes('A workstream named "Default" already exists.'));
    assert.equal(host.of('app_create_workstream').length, 0);
    assert.equal(sb.settings.creatingWorkstream, true);
  });

  it('shows server errors from creating a workstream while keeping the dialog open', async () => {
    const { sb, show, press, host } = await start();
    host.answers.app_create_workstream = () => ({ isError: true, content: [{ type: 'text', text: 'disk full' }] });
    await press('wsbar:new');
    show().get(/^wsbar:name/).props.onInput('Release');
    await press('wsbar:create');
    assert.ok(show().text.includes('Could not update workstreams: disk full'));
    assert.equal(sb.settings.creatingWorkstream, true);
    assert.equal(sb.workstreamOpen, true);
  });

  it('creates a workstream from the settings form and cancels back to the list', async () => {
    const { host, sb, show, press } = await start();
    sb.open('settings');
    await settle();
    await press('settings-ws:new');
    assert.equal(sb.settings.creatingWorkstream, true);
    assert.ok(show().get(/^settings-ws:name/));
    await press('settings-ws:cancel');
    assert.equal(sb.settings.creatingWorkstream, false);
    assert.ok(show().get('settings-ws:new'));
    assert.ok(show().find('settings-ws:switch:ws_default'));
    await press('settings-ws:new');
    show().get(/^settings-ws:name/).props.onInput('Docs');
    show().get(/^settings-ws:description/).props.onInput('Documentation');
    await press('settings-ws:create');
    assert.deepEqual(host.of('app_create_workstream'), [
      { name: 'Docs', description: 'Documentation', activate: true, workspaceRoot: ROOT },
    ]);
    assert.equal(sb.snapshot.workstream?.name, 'Docs');
    assert.equal(sb.settings.creatingWorkstream, false);
    assert.ok(show().get('settings-ws:switch:' + 'ws_2'));
  });

  const withFeatureStream = (snap: WorkstreamSnapshot) => {
    const streams = snap.workstreams ?? [{
      id: 'ws_default', name: 'Default', active: true, createdAt: AT, updatedAt: AT,
      incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
    }];
    snap.workstreams = [
      ...streams,
      {
        id: 'ws_feature', name: 'Feature', active: false, createdAt: AT, updatedAt: AT,
        incompleteTasks: 1, completedTasks: 0, totalTasks: 1, runningWorkers: 0,
      },
    ].map((stream) => ({ ...stream, active: stream.id === (snap.workstream?.id ?? 'ws_default') }));
    return snap;
  };

  it('isolates buffered replies and worker sessions by workstream id when both streams have TASK-1', async () => {
    const { host, sb } = await start(withFeatureStream(full()));
    sb.openSession(host.snapshot.workers[0]!);
    await settle();
    assert.ok(sb.tabs.some((tab) => tab.id === 'agent:w1'));
    sb.select('inbox');
    await sb.answer(sb.snapshot.pendingQuestions[0]!, [
      { header: 'Scope', question: 'Question q1?', answer: 'Large' },
    ]);
    assert.equal(sb.buffered.length, 1);
    assert.equal(host.said.length, 0);

    host.snapshot.pendingQuestions = [];
    await sb.switchWorkstream('ws_feature');
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.ok(sb.snapshot.tasks.some((t) => t.id === 'TASK-1'));
    assert.equal(sb.buffered.length, 0);
    assert.equal(sb.tabs.some((tab) => tab.kind === 'session'), false);
    assert.equal(sb.sessions.size, 0);
    assert.equal(host.said.length, 0);
    await sb.tick(0);
    assert.equal(host.said.length, 0);
  });

  it('drops in-flight answers and stale polls after switching workstreams', async () => {
    const snap = withFeatureStream(full());
    const { host, sb } = await start(snap);
    let finishAnswer: ((value: ToolResult) => void) | undefined;
    let finishPoll: ((value: ToolResult) => void) | undefined;
    host.answers.app_answer_question = () => new Promise((resolve) => { finishAnswer = resolve; });
    host.answers.app_get_snapshot = () => new Promise((resolve) => { finishPoll = resolve; });
    const answering = sb.answer(sb.snapshot.pendingQuestions[0]!, [
      { header: 'Scope', question: 'Question q1?', answer: 'Large' },
    ]);
    const polling = sb.refresh();
    await settle();
    assert.ok(finishAnswer && finishPoll);

    host.snapshot.pendingQuestions = [];
    await sb.switchWorkstream('ws_feature');
    finishPoll({ structuredContent: structuredClone(snap) });
    finishAnswer({ structuredContent: { ok: true } });
    await Promise.all([polling, answering]);
    await settle();
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(sb.buffered.length, 0);
    assert.equal(host.said.length, 0);
  });

  it('does not restore refused answers into a newly selected workstream', async () => {
    const snap = withFeatureStream(project({ pendingQuestions: [question('q1')] }));
    const { host, sb } = await start(snap);
    let finishSay: ((value: string | null) => void) | undefined;
    host.say = () => new Promise((resolve) => { finishSay = resolve; });
    sb.select('inbox');
    const answering = sb.answer(sb.snapshot.pendingQuestions[0]!, [
      { header: 'Scope', question: 'Question q1?', answer: 'Small (Recommended)' },
    ]);
    await settle();
    assert.ok(finishSay);
    host.snapshot.pendingQuestions = [];
    await sb.switchWorkstream('ws_feature');
    finishSay('the session was stopped');
    await answering;
    await settle();
    assert.equal(sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(sb.buffered.length, 0);
    assert.equal(host.said.length, 0);
    assert.equal(host.toasts.includes('the session was stopped'), false);
  });

  it('discards switch and create responses after disconnect or workspace change', async () => {
    const first = withFeatureStream(full());
    const a = await start(first);
    let finishSwitch: ((value: ToolResult) => void) | undefined;
    a.host.answers.app_switch_workstream = () => new Promise((resolve) => { finishSwitch = resolve; });
    const switching = a.sb.switchWorkstream('ws_feature');
    await settle();
    assert.ok(finishSwitch);
    a.sb.disconnect();
    finishSwitch({
      structuredContent: {
        ...structuredClone(first),
        workstream: { id: 'ws_feature', name: 'Feature' },
        workstreams: (first.workstreams ?? []).map((stream) => ({
          ...stream, active: stream.id === 'ws_feature',
        })),
      },
    });
    await switching;
    assert.equal(a.sb.snapshot.state.workspaceRoot, '');
    assert.notEqual(a.sb.snapshot.workstream?.id, 'ws_feature');
    assert.equal(a.host.toasts.some((toast) => toast.includes('Feature')), false);

    const second = withFeatureStream(full());
    const b = await start(second);
    let finishCreate: ((value: ToolResult) => void) | undefined;
    b.host.answers.app_create_workstream = () => new Promise((resolve) => { finishCreate = resolve; });
    const creating = b.sb.createWorkstream('Release', 'Ship');
    await settle();
    assert.ok(finishCreate);
    const other = project({
      workstream: { id: 'ws_other', name: 'Other' },
      workstreams: [{
        id: 'ws_other', name: 'Other', active: true, createdAt: AT, updatedAt: AT,
        incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
      }],
    });
    other.state = {
      ...other.state, workspaceRoot: '/work/other', title: 'Other', workstreamDir: '/work/other/.workstream',
    };
    b.host.snapshot = other;
    await b.sb.bind('/work/other');
    assert.equal(b.sb.snapshot.state.workspaceRoot, '/work/other');
    finishCreate({
      structuredContent: {
        ...structuredClone(second),
        workstream: { id: 'ws_release', name: 'Release' },
        workstreams: [
          ...(second.workstreams ?? []),
          {
            id: 'ws_release', name: 'Release', active: true, createdAt: AT, updatedAt: AT,
            incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
          },
        ].map((stream) => ({ ...stream, active: stream.id === 'ws_release' })),
      },
    });
    await creating;
    assert.equal(b.sb.snapshot.state.workspaceRoot, '/work/other');
    assert.equal(b.sb.snapshot.workstream?.id, 'ws_other');
    assert.equal(b.host.toasts.some((toast) => toast.includes('Release')), false);
  });

  it('invalidates in-flight polls when creating an inactive workstream', async () => {
    const snap = project();
    const { host, sb } = await start(snap);
    let finishPoll: ((value: ToolResult) => void) | undefined;
    host.answers.app_get_snapshot = () => new Promise((resolve) => { finishPoll = resolve; });
    const polling = sb.refresh();
    await settle();
    assert.ok(finishPoll);
    await sb.createWorkstream('Later', '', false);
    assert.ok(sb.snapshot.workstreams?.some((stream) => stream.name === 'Later'));
    finishPoll({ structuredContent: structuredClone(snap) });
    await polling;
    await settle();
    assert.ok(sb.snapshot.workstreams?.some((stream) => stream.name === 'Later'));
  });

  it('keeps an in-flight merge alive and releases its lock after creating an inactive workstream', async () => {
    const card = question('q1', {
      questions: [{
        header: 'Merge', question: 'Merge PR #7?', context: '', options: ['Merge PR #7 (Recommended)', 'Hold'],
        mergeAction: { optionIndex: 0, repo: 'o/r', prNumbers: [7] },
      }],
    });
    const snap = project({
      pendingQuestions: [card],
      capabilities: {
        hasGitRepo: true, hasGitWorktree: true, defaultBranch: 'main', hasGitHubRemote: true, githubOrigin: 'o/r',
      },
    });
    const { host, sb } = await start(snap);
    sb.select('inbox');
    let finish: ((value: ToolResult) => void) | undefined;
    host.answers.app_merge_and_verify = () => new Promise((resolve) => { finish = resolve; });
    const delivering = sb.answer(card, [
      { header: 'Merge', question: 'Merge PR #7?', answer: 'Merge PR #7 (Recommended)' },
    ]);
    await settle();
    assert.ok(finish);
    await sb.createWorkstream('Later', '', false);
    assert.equal(sb.snapshot.workstream?.id, 'ws_default');
    finish({ structuredContent: { ok: true, mergedPrs: [7], cleanedTaskIds: [], verifyResults: [] } });
    await delivering;
    await settle();
    assert.equal(sb.mergingSetId, null);
    assert.ok(host.toasts.includes('Merged & verified #7'));
    assert.ok(host.toasts.some((toast) => toast.includes('Later')));
  });

  it('does not switch or create workstreams before initialization or confirmation', async () => {
    const snap = project();
    snap.state.initialized = false;
    const { host, sb } = await start(snap);
    await sb.switchWorkstream('ws_default');
    await sb.createWorkstream('Release', '');
    assert.equal(host.of('app_switch_workstream').length, 0);
    assert.equal(host.of('app_create_workstream').length, 0);

    snap.state.initialized = true;
    snap.requiresProjectConfirmation = true;
    await sb.refresh();
    await sb.switchWorkstream('ws_default');
    await sb.createWorkstream('Release', '');
    assert.equal(host.of('app_switch_workstream').length, 0);
    assert.equal(host.of('app_create_workstream').length, 0);
  });

  it('confirms before it switches the mode', async () => {
    const { host, sb, press } = await start(project());
    sb.open('settings');
    await settle();
    await press('mode:extreme');
    assert.equal(host.of('app_update_worker_profile').length, 0);
    await press('mode-confirm');
    assert.deepEqual(host.of('app_update_worker_profile'), [{ delegationMode: 'extreme', workspaceRoot: ROOT }]);
  });

  it('renders compact PR and Issue links in a single-repo workspace and repo-qualified ones in a multi-repo workspace', async () => {
    const single = project();
    single.tasks = [task('TASK-1', {
      links: [{ pr_url: 'https://github.com/o/r/pull/7' }],
      githubIssue: { owner: 'o', repo: 'r', number: 3, url: 'https://github.com/o/r/issues/3' },
    })];
    const one = await start(single);
    one.sb.tasks.expanded.add('TASK-1');
    const singleText = one.show().text;
    assert.match(singleText, /PR #7/);
    assert.match(singleText, /Issue #3/);
    assert.doesNotMatch(singleText, /o\/r#7/);
    one.sb.tasks.view = 'board';
    assert.match(one.show().text, /PR #7/);
    one.sb.tasks.view = 'list';

    const multi = project({
      workspaceRepos: [
        { id: 'r', name: 'r', path: ROOT, github: { owner: 'o', repo: 'r' } },
        { id: 'api', name: 'api', path: `${ROOT}/api`, github: { owner: 'acme', repo: 'api' } },
      ],
    });
    multi.tasks = [task('TASK-1', {
      links: [
        { pr_url: 'https://github.com/acme/api/pull/9' },
        { issue: { owner: 'other', repo: 'repo', number: 9, url: 'https://github.com/other/repo/issues/9', label: 'Follow-up' } },
      ],
      githubIssue: { owner: 'o', repo: 'r', number: 3, url: 'https://github.com/o/r/issues/3' },
    })];
    const many = await start(multi);
    many.sb.tasks.expanded.add('TASK-1');
    const multiText = many.show().text;
    assert.match(multiText, /acme\/api#9/);
    assert.match(multiText, /other\/repo#9/);
    assert.match(multiText, /Follow-up/);
    assert.match(multiText, /o\/r#3/);
    many.sb.tasks.view = 'board';
    assert.match(many.show().text, /acme\/api#9/);
  });

  it('shows linked PR and Issue references in the PRs tab with compact or repo-qualified labels', async () => {
    for (const multiRepo of [false, true] as const) {
      const snap = project({
        workspaceRepos: multiRepo
          ? [
            { id: 'r', name: 'r', path: ROOT, github: { owner: 'o', repo: 'r' } },
            { id: 'api', name: 'api', path: `${ROOT}/api`, github: { owner: 'acme', repo: 'api' } },
          ]
          : [{ id: 'r', name: 'r', path: ROOT, github: { owner: 'o', repo: 'r' } }],
      });
      snap.tasks = [task('TASK-1', {
        links: multiRepo
          ? [
            { pr_url: 'https://github.com/o/r/pull/9', repo: 'o/r' },
            { pr_url: 'https://github.com/acme/api/pull/12' },
            { issue: { owner: 'acme', repo: 'api', number: 5, url: 'https://github.com/acme/api/issues/5' } },
          ]
          : [
            { pr_url: 'https://github.com/o/r/pull/9', repo: 'o/r' },
            { issue: { owner: 'o', repo: 'r', number: 5, url: 'https://github.com/o/r/issues/5' } },
          ],
      })];
      const { sb, show } = await start(snap);
      sb.open('prs');
      await settle();
      const text = show().text;
      if (multiRepo) {
        assert.match(text, /o\/r#9/);
        assert.match(text, /acme\/api#12/);
        assert.match(text, /acme\/api#5/);
        assert.ok(show().nodes.some((n) => n.children.includes('o/r')));
      } else {
        assert.match(text, /PR #9/);
        assert.match(text, /Issue #5/);
        assert.doesNotMatch(text, /o\/r#9/);
      }
    }
  });

  it('keeps unsaved worker choices through polls and saves them together', async () => {
    const { host, sb, show, press } = await start(project());
    sb.open('settings');
    await settle();
    show('terminal').get('default-cli').props.onSelect('codex');
    show('terminal').get('default-model').props.onSelect('m2');
    await press('roles');
    show('terminal').get('role:review').props.onSelect('droid');
    await sb.tick(0);
    assert.equal(show('terminal').get('default-model').props.value, 'm2');
    await press('save');
    const [patch] = host.of('app_update_worker_profile');
    assert.deepEqual(patch!.defaultProfile, { provider: 'codex', model: 'm2', reasoningEffort: 'high' });
    assert.deepEqual(patch!.roleOverrides, {
      research: null, implementation: null, verification: null,
      review: { provider: 'droid', model: 'inherit', reasoningEffort: 'high' },
    });
  });

  it('offers its own subagents and the CLI of the other host', async () => {
    const snap = project();
    const like = snap.detectedClis[0]!;
    snap.detectedClis.push(
      { ...like, provider: 'claude', label: 'Claude Subagent', native: true, available: true },
      { ...like, provider: 'antigravity', label: 'Antigravity CLI', available: true });
    snap.profiles.defaultProfile = { provider: 'claude', model: 'inherit', reasoningEffort: 'high' };
    const { sb, show, press } = await start(snap);
    sb.open('settings');
    await settle();
    const { value, options } = show('terminal').get('default-cli').props;
    assert.equal(value, 'claude');
    assert.deepEqual(options.map((o: { value: string }) => o.value), ['codex', 'droid', 'claude', 'antigravity']);
    assert.match(show().text, /Claude Subagent/);
    // As in the page: a logo before each name, and the state behind it.
    await press('default-cli');
    const item = walk(show().get('pick:default-cli:droid'));
    assert.ok(item.some((n) => n.type === 'Svg'));
    assert.ok(item.some((n) => n.children.includes('missing')));
    assert.ok(walk(show().get('default-cli')).some((n) => n.type === 'Svg'));
  });

  it('says when the other host orchestrates, and asks the conversation to take over', async () => {
    const snap = { ...project(), host: 'claude-code' as const };
    const { host, sb, show, press } = await start(snap);
    assert.equal(show().find('take-over'), undefined);
    snap.state.orchestratorHost = 'antigravity';
    await sb.refresh();
    assert.match(show().text, /Antigravity is orchestrating/);
    const desk = show();
    const action = desk.get('take-over');
    const banner = desk.nodes.find((n) => n.props.backgroundColor === '#8b8f9a1d' && walk(n).includes(action));
    if (!banner) throw new Error('Missing take-over banner');
    assert.equal(banner.props.height, 1.4);
    assert.ok(walk(banner).some((n) => n.props.source === brandSvg('antigravity')));
    assert.ok(walk(action).some((n) => n.props.backgroundColor === '#ffffff24'));
    for (const on of ['terminal', 'vscode']) {
      const screen = show(on);
      assert.ok(screen.get('take-over'));
      const by = screen.nodes.find((n) => n.children.some((c) => typeof c === 'string' && c.includes('Antigravity is orchestrating')));
      assert.equal(by?.props.color, 'suggestion');
    }
    await press('take-over');
    assert.match(host.said.at(-1)!.text, /Call take_over_workstream/);
  });
});

describe('Claude Code sidebar: module', () => {
  const staged = (file: string) => path.join(repoRoot, 'claude-code/dist', path.relative(path.dirname(repoRoot), file));
  const entry = path.join(repoRoot, 'claude-code/sidebar/register.ts');

  it('imports only files of its own, as Claude Code requires', () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = fs.readFileSync(file, 'utf8');
      assert.equal(fs.readFileSync(staged(file), 'utf8'), source, file);
      assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(|\bset(Timeout|Interval)\b|\bprocess\.(env|cwd|platform)\b/, file);
      for (const [, typeOnly, specifier] of source.matchAll(/^(?:import|export)\s+(type\s)?[^;]*?from\s+'([^']+)'/gm)) {
        if (typeOnly) continue;
        assert.match(specifier!, /^\.\.?\//, `${file} imports ${specifier}`);
        const base = path.resolve(path.dirname(file), specifier!).replace(/\.js$/, '');
        const found = [`${base}.ts`, `${base}.tsx`].find((f) => fs.existsSync(f));
        assert.ok(found, `${file}: ${specifier}`);
        assert.doesNotMatch(found, /\.tsx$/, `${file} pulls in a React component`);
        visit(found);
      }
    };
    visit(entry);
    assert.ok(seen.size > 15);
    visit(path.join(repoRoot, 'claude-code/sidebar/backdrop.ts'));
  });

  it('is wired to the pane, the command, the poll and the server of this plugin', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude-plugin/plugin.json'), 'utf8'));
    const { modules } = JSON.parse(fs.readFileSync(path.join(repoRoot, manifest.hooks), 'utf8'));
    assert.deepEqual(modules.map((m: string) => path.resolve(repoRoot, 'claude-code', m)), [staged(entry)]);
    const [server] = Object.keys(manifest.mcpServers);

    const { register }: typeof import('../claude-code/sidebar/register') = await import(staged(entry));
    const hooks: Record<string, { match: any; run: (...args: any[]) => any }> = {};
    register((event: string, match: any, run?: any) => {
      const name = event === 'ui.render' ? `${event} ${match.component}`
         : event;
      hooks[name] = { match: run ? match : null, run: run ?? match };
      return { catch: (recover: (...args: any[]) => any) => { hooks[`${name} catch`] = { match: null, run: recover }; } };
    });

    const log: any[][] = [];
    const last = (kind: string) => log.filter((entry) => entry[0] === kind).at(-1)!;
    let beat = () => {};
    const open = new Set<string>();
    let surfaces = ['terminal'];
    let answer: () => any = () => ({ isPlaced: true });
    const env: Record<string, string> = { WORKSTREAM_WORKER_ID: 'w1' };
    const $ = {
      env: { get: async (name: string) => env[name] },
      command: { register: async (spec: any) => log.push(['command', spec.name]) },
      clock: { every: (ms: number, fn: () => void) => { beat = fn; log.push(['every', ms]); }, now: async () => 1 },
      mcp: { call: async (...args: any[]) => {
        log.push(['call', ...args]);
        return { content: [], structuredContent: full() };
      } },
      session: { surfaces: async () => surfaces },
      prompt: { submit: async (input: any) => { log.push(['submit', input]); return { text: input.text }; } },
      fs: { read: async () => '' },
      ui: {
        open: async ({ id, focus }: any) => {
          log.push(['open', id, focus]);
          const result = answer();
          open.add(id);
          return result;
        },
        panes: async () => [...open].map((id) => ({ id, isPlaced: answer().isPlaced })),
        invalidate: () => {}, log: () => {}, toast: (text: string) => log.push(['toast', text]), scroll: async () => ({}), copy: async () => ({ isCopied: true }),
        resolve: () => el,
      },
    };
    const begin = () => hooks['session.start']!.run($, {}, async () => ({ cwd: ROOT }));
    assert.deepEqual(await begin(), { cwd: ROOT });
    assert.deepEqual(log, [], 'A worker gets no sidebar');
    delete env.WORKSTREAM_WORKER_ID;
    await begin();
    beat();
    await settle();
    for (let i = 0; i < 4; i += 1) { beat(); await settle(); }
    assert.deepEqual(log.slice(0, 2), [['command', 'workstream-sidebar'], ['every', 3000]]);
    assert.equal(log.length, 3, 'A closed pane is read once in five beats, for the launcher');
    assert.equal(last('call')[2], 'app_get_snapshot');
    log.length = 2;

    assert.deepEqual(hooks['command.run']!.match, { command: 'workstream-sidebar' });
    assert.deepEqual(await hooks['command.run']!.run($, { args: '' }), {});
    assert.deepEqual(log.slice(2), [
      ['open', 'workstream', true],
      ['call', `plugin:${manifest.name}:${server}`, 'app_get_snapshot', { workspaceRoot: ROOT }, { asApp: true }],
    ]);
    beat();
    await settle();
    assert.equal(log.length, 5);
    assert.equal(last('call')[2], 'app_get_snapshot');

    const other = { requestId: 'someone-else' };
    assert.equal(await hooks['ui.render Pane']!.run($, other, async (e: unknown) => e), other);
    const tree = await hooks['ui.render Pane']!.run($, { requestId: 'workstream', surface: 'desktop' }, assert.fail);
    assert.ok(walk(tree).some((n) => n.props.key === 'task:TASK-1'));

    // The words in an empty field make way for the keyboard, and Claude Code moves it as before.
    const drawnWords = async () => walk(await hooks['ui.render Pane']!.run($, { requestId: 'workstream', surface: 'desktop' }, assert.fail)).some((n) => n.children.includes('Search tasks...'));
    const field = walk(tree).find((n) => n.type === 'Input')!.props.key;
    assert.equal(await drawnWords(), true);
    for (const [move, shown] of [[{ requestId: 'workstream', element: field }, false], [{ requestId: 'someone-else' }, false], [{ requestId: 'workstream' }, true]] as const) {
      assert.equal(await hooks['ui.focus']!.run($, move, async (e: unknown) => e), move);
      assert.equal(await drawnWords(), shown);
    }

    const pane = async (isFocused: boolean, surface = 'desktop') => walk(await hooks['ui.render Pane']!.run($, {
      requestId: 'workstream', surface, props: { isFocused },
    }, assert.fail));
    const menu = (nodes: Drawn[]) => nodes.some((n) => n.props.key === 'close-floating');
    (await pane(false)).find((n) => n.props.key === 'tab-menu')!.props.onPress();
    assert.ok(menu(await pane(false)), 'An unfocused redraw alone is not a loss of focus');
    assert.ok(menu(await pane(true)));
    await pane(false, 'terminal');
    assert.ok(menu(await pane(true)));
    assert.equal(menu(await pane(false)), false);

    (await pane(true)).find((n) => n.props.key === 'tab-menu')!.props.onPress();
    const dismiss = { requestId: 'workstream', surface: 'desktop', element: 'close-floating', data: 'dismiss' };
    const message = (e: unknown) => hooks['ui.message']!.run($, e, async () => ({}));
    for (const other of [{ requestId: 'other' }, { surface: 'terminal' }, { element: 'other' }, { data: 'other' }]) {
      await message({ ...dismiss, ...other });
      assert.ok(menu(await pane(true)));
    }
    await message(dismiss);
    assert.equal(menu(await pane(true)), false);

    (await pane(true)).find((n) => n.props.key === 'tab:agents')!.props.onPress();
    (await pane(true)).find((n) => n.props.key === 'agent:w1')!.props.onPress();
    await settle();
    let finish: (() => void) | undefined;
    const clock = { ...$.clock, after(ms: number, fn: () => void) {
      assert.equal(ms, 120);
      finish = fn;
      return { cancel() { finish = undefined; } };
    } };
    const at = (offset: number) => hooks['ui.render Pane']!.run({ ...$, clock }, {
      requestId: 'workstream', surface: 'desktop', props: { scroll: { offset, bodyRows: 30 } },
    }, assert.fail);
    assert.equal((await at(0)).children.at(-1).props.top, undefined);
    const move = { origin: { kind: 'person' }, by: 15, component: 'Pane', requestId: 'workstream', offset: 15, bodyRows: 30, contentRows: 46 };
    assert.equal(await hooks['ui.scroll']!.run({ ...$, clock }, move, async (event: unknown) => event), move);
    assert.equal((await at(15)).children.at(-1).props.height, 0);
    finish!();
    const settled = await at(15);
    assert.equal(settled.children.at(-1).props.top, undefined);
    walk(settled).find((n) => n.props.key?.startsWith('draft:'))!.props.onInput('one\ntwo');
    assert.equal((await at(17)).children.at(-1).props.top, undefined);
    assert.equal((await at(20)).children.at(-1).props.bottom, 0);
    (await pane(true)).find((n) => n.props.key === 'tab:tasks')!.props.onPress();

    const refused = Object.assign(async () => null, { error: { kind: 'throw', message: 'a tree Pane refuses' }, called: false });
    const broken = await hooks['ui.render Pane catch']!.run($, { requestId: 'workstream', surface: 'desktop' }, refused);
    assert.ok(walk(broken).some((n) => n.children.includes('a tree Pane refuses')));

    const { match, run } = hooks['tool.call']!;
    assert.equal(match.tool, `mcp__plugin_${manifest.name}_${server}__open_workstream`);
    const result = { result: 'ready' };
    assert.equal(await run($, {}, async () => result), result);
    assert.deepEqual(last('open'), ['open', 'workstream', undefined]);
    assert.deepEqual(last('call')[3], {});
    // The sidebar follows the project that the Orchestrator opened, as in Antigravity.
    await run($, { workspaceRoot: '/work/other' }, async () => result);
    assert.deepEqual(last('call')[3], { workspaceRoot: '/work/other' });

    const before = log.length;
    await run($, { agentId: 'a' }, async () => result);
    await run($, {}, async () => ({ deny: 'No' }));
    await run($, {}, async () => ({ ...result, isError: true }));
    assert.equal(log.length, before);

    // A pane that is not shown says why, and leaves a button in its place.
    const band = (props = { hasSurvey: false }) =>
      hooks['ui.render AbovePrompt']!.run($, { surface: 'desktop', props }, async () => null);
    assert.equal(await band(), null, 'No launcher beside an open pane');
    answer = () => ({ isPlaced: false, reason: 'unasked below 144 columns' });
    assert.equal(await run($, {}, async () => result), result);
    assert.equal(await band({ hasSurvey: true }), null);
    const launcher = walk(await band()).find((n) => n.props.key === 'launcher-open')!;
    assert.match((await hooks['command.run']!.run($, { args: '' })).text, /not showing: unasked below 144 columns/);
    answer = () => { throw new Error('refused'); };
    assert.match((await hooks['command.run']!.run($, { args: '' })).text, /not showing: refused/);
    launcher.props.onPress();
    await settle();
    assert.match(last('toast')[1], /refused/);
    answer = () => ({ isPlaced: true });
    launcher.props.onPress();
    await settle();
    assert.deepEqual(last('open'), ['open', 'workstream', true]);
    assert.equal(await band(), null);

    // The desktop app is served like the others, and never at the cost of a turn of Claude's.
    const opens = () => log.filter(([kind]: any[]) => kind === 'open');
    surfaces = ['desktop'];
    log.length = 0;
    await run($, {}, async () => result);
    assert.deepEqual(opens(), [['open', 'workstream', undefined]]);
    for (const args of ['', 'simple']) assert.deepEqual(await hooks['command.run']!.run($, { args }), {});
    assert.deepEqual(opens().slice(1), [['open', 'workstream', true], ['open', 'workstream', true]]);

    // Before anything draws the session no pane is opened, because it would stay open unseen.
    const attach = async (surface: string) => {
      surfaces = [surface];
      assert.deepEqual(await hooks['session.attach']!.run($, { surface, clientId: 'c' }, async () => ({ clientId: 'c' })), { clientId: 'c' });
    };
    for (const surface of ['desktop', 'vscode']) {
      log.length = 0;
      surfaces = [];
      await run($, {}, async () => result);
      assert.deepEqual(opens(), []);
      await attach('mobile');
      assert.deepEqual(opens(), []);
      await attach(surface);
      await attach(surface);
      assert.deepEqual(opens(), [['open', 'workstream', undefined]], 'Only once');
      surfaces = [];
      assert.match((await hooks['command.run']!.run($, { args: '' })).text, /opens once/);
      await run($, {}, async () => result);
      await attach(surface);
      assert.deepEqual(last('open'), ['open', 'workstream', true], 'The person asked for it');
    }
    assert.equal(log.some(([kind]: any[]) => kind === 'submit'), false);
  });
});

describe('Claude Code sidebar: brand icons', () => {
  it('draws an SVG for every CLI, with the status dot when there is one', async () => {
    const { brandSvg } = await import('../claude-code/sidebar/icons');
    const providers = ['claude', 'codex', 'droid', 'pi', 'antigravity'] as const;
    for (const provider of providers) {
      for (const mark of [undefined, 'running' as const, 'waiting' as const, 'failed' as const]) {
        const svg = brandSvg(provider, mark, 16);
        assert.match(svg, /^<svg [^]*<\/svg>$/, `${provider} ${mark}`);
        if (mark) assert.match(svg, /<circle cx="19\.8"/, `${provider} ${mark} dot`);
      }
    }
  });

  it('keeps the brand vectors identical to the web agent-icons', async () => {
    const { brandSvg } = await import('../claude-code/sidebar/icons');
    // The native Factory and Pi marks are the same paths the web masks, on the same 24 grid.
    const factory = brandSvg('droid');
    const pi = brandSvg('pi');
    const factoryAsset = fs.readFileSync(path.join(repoRoot, '../ui/assets/agent-icons/factory.svg'), 'utf8');
    const piAsset = fs.readFileSync(path.join(repoRoot, '../ui/assets/agent-icons/pi.svg'), 'utf8');
    for (const d of factoryAsset.matchAll(/d="([^"]{40,})"/g)) {
      assert.ok(factory.includes(d[1].slice(0, 80)), 'factory path shared with web asset');
      break;
    }
    for (const d of piAsset.matchAll(/d="([^"]+)"/g)) {
      assert.ok(pi.includes(d[1]), 'pi path shared with web asset');
    }
    // Antigravity shares the web mask silhouette as its clipPath.
    const ag = brandSvg('antigravity');
    const agAsset = fs.readFileSync(path.join(repoRoot, '../ui/assets/agent-icons/antigravity.svg'), 'utf8');
    const mask = agAsset.match(/<mask[^>]*>\s*<path d="([^"]+)"/);
    assert.ok(mask, 'web antigravity mask found');
    assert.ok(ag.includes(mask![1]), 'antigravity clipPath matches web mask');
  });

  it('keeps every url(#…) reference backed by a matching id, and brand scales non-zero', async () => {
    const { brandSvg } = await import('../claude-code/sidebar/icons');
    for (const provider of ['claude', 'codex', 'droid', 'pi', 'antigravity'] as const) {
      const svg = brandSvg(provider);
      const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
      for (const ref of svg.matchAll(/url\(#([^)]+)\)/g)) {
        assert.ok(ids.has(ref[1]), `${provider}: url(#${ref[1]}) has a matching id`);
      }
    }
    // Factory and Pi wrap their mark in a scale(); a zero scale would collapse it to nothing.
    for (const provider of ['droid', 'pi'] as const) {
      const scale = brandSvg(provider).match(/scale\((-?[\d.]+)\)/);
      assert.ok(scale && Number(scale[1]) !== 0, `${provider}: scale(${scale?.[1]}) is non-zero`);
    }
  });
});

describe('Claude Code sidebar: wave dock', () => {
  it('bounds the shadow to the capsule inside the centered dock, with and without scroll data', async () => {
    const { sb } = await start();
    for (const scroll of [undefined, { rows: 28, scrollOffset: 0 }, { rows: 28, scrollOffset: 13 }]) {
      const screen = new Screen(sb, 'desktop', 32, scroll);
      const panel = screen.parent(screen.get('wave'));
      const box = screen.parent(panel);
      const dock = screen.parent(box);
      assert.equal(dock.props.position, 'absolute');
      assert.equal(dock.props.alignItems, 'center');
      assert.equal(box.props.width, undefined);
      assert.equal(box.props.position, undefined);
      const shadow = box.children[0] as Drawn;
      assert.ok(shadow.props.blur > 0 && shadow.props.blur * 3 * 8.4 <= 10 + shadow.props.left * 8.4);
      assert.equal(shadow.props.position, 'absolute');
      assert.equal((panel.children[0] as Drawn).props.position, 'absolute');
      if (scroll) {
        assert.equal(screen.tree.props.minHeight, scroll.rows);
        assert.equal(dock.props.top, scroll.scrollOffset + scroll.rows - 2.2);
      } else {
        assert.equal(dock.props.bottom, 2.2);
      }
      assert.equal(screen.nodes.find((n) => n.props.overflowY === 'scroll')?.props.paddingBottom, 5.6);
    }
  });

  it('opens above the capsule and closes on backdrop, toggle and worker presses', async () => {
    const { sb, show } = await start();
    assert.ok(show().get('wave').props.label.includes('1/2'));
    assert.equal(show().find(/^wave:/), undefined);
    show().press('wave');
    const open = show();
    assert.ok(sb.floating);
    const list = open.nodes.find((n) => n.props.position === 'absolute' && walk(n).includes(open.get('wave:w1')) && !walk(n).includes(open.get('wave')));
    assert.ok(list);
    assert.equal(list.props.bottom, 0.3);
    assert.equal(open.parent(list).props.height, 0, 'The dock must not intercept clicks beside the capsule');
    assert.ok(open.get('wave:w2'));
    open.press('close-floating');
    assert.equal(sb.floating, false);
    open.press('wave');
    assert.equal(sb.waveOpen, false);
    show().press('wave');
    show().press('wave:w1');
    assert.equal(sb.waveOpen, false);
    assert.equal(sb.activeId, 'agent:w1');
    assert.equal(show().find('wave'), undefined);
  });

  it('shows and reports unexpected interruptions', async () => {
    const lost = worker('one', 'TASK-7', { status: 'interrupted', failureReason: 'process_exited_unexpectedly' });
    const { sb, show, press } = await start(project({ workers: [lost] }));
    sb.select('agents');
    assert.match(JSON.stringify(show().tree), /Interrupted unexpectedly/);
    await press('agent-menu:one');
    assert.ok(show().get('agent-report:one'));
  });

  it('恢复实现 Worker 时保留锚点并排除空闲期任务和同任务已完成复核', async () => {
    const { show } = await start(project({ workers: [
      worker('impl', 'TASK-7', { createdAt: '2025-01-01T00:00:00Z', turnStartedAt: '2026-12-01T00:00:00Z' }),
      worker('review', 'TASK-7', { status: 'completed', role: 'review', finishedAt: AT }),
      worker('other', 'TASK-8', { status: 'completed', finishedAt: AT }),
    ] }));
    assert.ok(show().get('wave').props.label.includes('0/1'));
    show().press('wave');
    assert.ok(show().get('wave:impl'));
    assert.equal(show().find('wave:review'), undefined);
    assert.equal(show().find('wave:other'), undefined);
  });

  it('shows a single task on a short page and removes its backdrop when the wave ends', async () => {
    const { sb, host, show } = await start(project({ workers: [worker('one', 'TASK-7')] }));
    const screen = new Screen(sb, 'desktop', 32, { rows: 40, scrollOffset: 0 });
    assert.ok(screen.get('wave').props.label.includes('0/1'));
    assert.equal(screen.tree.props.minHeight, 40);
    screen.press('wave');
    assert.ok(show().get('wave:one'));
    host.snapshot.workers[0]!.status = 'failed';
    await sb.refresh();
    assert.match(show().get('wave').props.label, /failed/i);
    host.snapshot.workers[0]!.orchestratorNotified = true;
    await sb.refresh();
    assert.equal(show().find('wave'), undefined);
    assert.equal(show().find('close-floating'), undefined);
    assert.equal(sb.waveOpen, false);
  });

  it('yields to menus and pickers on the current page only', async () => {
    const { sb, show } = await start();
    for (const key of ['filter', 'tab-menu', 'agent-menu:w1', 'default-cli']) {
      if (key === 'agent-menu:w1') sb.select('agents');
      if (key === 'default-cli') sb.open('settings');
      show().press(key);
      assert.equal(show().find('wave'), undefined, key);
      show().press('close-floating');
      assert.ok(show().get('wave'));
    }
    sb.tasks.filterOpen = true;
    assert.ok(show().get('wave'));
  });

  it('keeps the inline list on terminal and VS Code', async () => {
    const { sb, show } = await start();
    sb.open('settings');
    for (const on of ['terminal', 'vscode']) {
      show(on).press('wave');
      show(on).press(/^mode-help:/);
      const open = show(on);
      assert.ok(open.get('wave:w1'));
      assert.equal(open.find('close-floating'), undefined);
      assert.ok(!open.nodes.some((n) => n.props.position === 'absolute'));
      open.press('wave');
    }
  });
});

describe('Claude Code sidebar: icons', () => {
  it('keeps CI and check icons at their original sizes and viewBoxes', () => {
    for (const svg of [CI_SVG.pass, CI_SVG.fail]) {
      assert.match(svg, /width="14" height="14" viewBox="0 0 16 16"/);
    }
    for (const svg of [CI_SVG.pending, ...Object.values(CHECK_SVG.square), ...Object.values(CHECK_SVG.round)]) {
      assert.match(svg, /width="14" height="14" viewBox="0 0 14 14"/);
    }
  });

  it('masks the sweep to the logo and hides only the highlight for reduced motion', () => {
    for (const provider of ['claude', 'codex', 'droid', 'pi', 'antigravity'] as const) {
      const running = brandSvg(provider, undefined, 16, true);
      assert.equal(running, brandSvg(provider, undefined, 16, true));
      assert.match(running, /<mask id="ws-sh-sheen"[^>]*mask-type:alpha"><use href="#logo"\/>/);
      assert.match(running, /<g id="highlight" mask="url\(#ws-sh-sheen\)">\s*<rect [^>]*fill="url\(#ws-sh-grad\)"/);
      assert.match(running, /values="-30 0;30 0;30 0" keyTimes="0;0\.65;1" dur="1\.65s"/);
      assert.match(running, /@media \(prefers-reduced-motion:reduce\)\{#highlight\{display:none\}\}/);
      assert.doesNotMatch(brandSvg(provider), /animateTransform/);
    }
    assert.match(brandSvg('antigravity', undefined, 16, true), /<g id="logo">[^]*<rect [^>]*w-agc-red[^]*<g id="highlight"/);
  });

  const sheens = (node: Drawn) => walk(node).filter((n) => n.type === 'Svg' && n.props.source.includes('animateTransform'));

  it('animates the running list and board chips at both widths, expanded worker and wave row, excluding filter choices', async () => {
    const { sb, show } = await start();
    show().press('task:TASK-2');
    assert.equal(sheens(show().get('task-worker:TASK-2:w1')).length, 1);
    show().press('wave');
    assert.equal(sheens(show().get('wave:w1')).length, 1);
    assert.equal(sheens(show().get('wave:w2')).length, 0);
    show().press('close-floating');
    show().press('filter');
    show().press('filter-agents');
    assert.equal(sheens(show().get('filter-agent:w1')).length, 0);
    show().press('close-floating');
    for (const view of ['list', 'board'] as const) {
      sb.tasks.view = view;
      const key = view === 'list' ? 'task' : 'card-worker';
      for (const width of [32, 60]) {
        const screen = new Screen(sb, 'desktop', width);
        const chip = screen.get(key + ':TASK-2');
        assert.equal(sheens(chip).length, 1);
        assert.equal(walk(chip).some((n) => n.children.includes('codex')), width === 60);
        assert.equal(sheens(screen.get(key + ':TASK-1')).length, 0);
      }
    }
    for (const on of ['terminal', 'vscode']) assert.ok(show(on).get('card-worker:TASK-2'));
  });

  it('keeps waiting and failed dots in the agents list and drops the running dot', async () => {
    const { sb, show } = await start();
    sb.select('agents');
    const mark = (id: string) => walk(show().get('agent:' + id)).find((n) => n.props.alt === 'codex')?.props.source;
    assert.equal(mark('w1'), brandSvg('codex', undefined, 16, true));
    assert.equal(mark('w2'), brandSvg('codex', 'waiting'));
    sb.snapshot.workers[0]!.status = 'failed';
    assert.equal(mark('w1'), brandSvg('codex', 'failed'));
  });

  it('animates the session tab, header and live reply, keeps history still and follows the latest snapshot', async () => {
    const { sb, show, host } = await start();
    sb.openSession(sb.snapshot.workers[0]!);
    await settle();
    const icons = () => show().nodes.filter((n) => n.type === 'Svg' && n.props.alt === 'codex').map((n) => n.props.source);
    const rounds = sb.sessions.get('w1')!.transcript!.rounds;
    rounds[1]!.endedAt = AT;
    const running = brandSvg('codex', undefined, 16, true);
    const still = brandSvg('codex');
    assert.deepEqual(icons(), [running, still, running]);
    sb.select('tasks');
    assert.equal(sheens(show().get('tab:agent:w1')).length, 1);
    sb.select('agent:w1');
    const live = rounds.pop()!;
    assert.deepEqual(icons(), [running, still]);
    rounds.push(live);
    for (const status of ['pending', 'waiting', 'failed', 'completed'] as const) {
      host.snapshot.workers[0]!.status = status;
      await sb.refresh();
      assert.equal(sheens(show().tree).length, 0, status);
      if (status === 'waiting') assert.equal(icons()[0], brandSvg('codex', 'waiting'));
      if (status === 'failed') assert.equal(icons().at(-1), brandSvg('codex', 'failed'));
    }
  });
});

it('opens the canonical plan from Files and falls back only for older snapshots', async () => {
  const planPath = ROOT + '/plans/current/plan.md';
  const links = [{ document: { path: 'unrelated.md' } }];
  const { sb, show, press } = await start(project({ tasks: [
    task('TASK-1', { links, planPath }), task('TASK-2', { links }),
  ] }));
  sb.open('files');
  assert.ok(show().get('file:' + ROOT + '/.workstream/tasks/TASK-2/plan.md'));
  assert.equal(show().find(/unrelated/), undefined);
  await press('file:' + planPath);
  assert.equal(sb.files.get(planPath)?.text, '# Plan');
});
