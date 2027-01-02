import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it } from 'node:test';
import { DICTIONARIES, I18nProvider, SUPPORTED_LOCALES } from '../../ui/i18n/index.js';
import type { TaskRecord, WorkerRunMeta, WorkstreamSnapshot } from '../../ui/types.js';
import { dumpDom, hasChrome } from './fixtures/chrome.js';

registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg')
      ? { format: 'module', source: `export default ${JSON.stringify(url.split('/').pop())}`, shortCircuit: true }
      : next(url, context),
});
const { TasksTab, TaskSubtaskRow } = await import('../../ui/components/TasksTab.js');

const timestamp = '2026-12-28T12:00:00Z';

function makeTask(partial: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    title: partial.id,
    notes: '',
    status: 'todo',
    stage: null,
    links: [],
    updatedAt: timestamp,
    ...partial,
  };
}

function makeWorker(partial: Partial<WorkerRunMeta> & { workerId: string; taskId: string }): WorkerRunMeta {
  return {
    title: partial.taskId,
    role: 'implementation',
    provider: 'codex',
    model: 'model',
    reasoningEffort: 'high',
    status: 'running',
    orchestratorNotified: false,
    createdAt: timestamp,
    ...partial,
  };
}

function snapshot(tasks: TaskRecord[], workers: WorkerRunMeta[] = []): WorkstreamSnapshot {
  return {
    state: {
      active: true,
      title: 'Demo',
      workspaceRoot: '/demo',
      workstreamDir: '/demo/.workstream',
      initialized: true,
      taskSource: 'native',
      githubProject: { enabled: false, autoSyncOnTaskUpdate: false },
    },
    tasks,
    workers,
    waitingTaskIds: [],
    handoffs: {},
    pendingQuestions: [],
    attentionItems: [],
    threads: [],
    sharedFiles: [],
    detectedClis: [],
    ledger: { progressEstimate: 0, current: '', history: [], updatedAt: timestamp },
    profiles: { defaultProfile: workers[0] ?? makeWorker({ workerId: 'w', taskId: 'TASK-1' }), roleOverrides: {}, autoNotifyOrchestrator: true, updatedAt: timestamp },
  };
}

const noop = () => {};

describe('milestone task rows', () => {
  it('renders a non-nested subtask row with a running mirror-sheen agent badge', () => {
    const child = makeTask({ id: 'TASK-2', title: 'Child work', status: 'in_progress' });
    const running = makeWorker({ workerId: 'wrk_run', taskId: 'TASK-2', provider: 'codex', status: 'running' });
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        rawLocale: 'zh-CN',
        children: createElement(TaskSubtaskRow, {
          task: child,
          label: 'TASK-2',
          worker: running,
          onToggle: noop,
          onOpenAgentSession: noop,
        }),
      })
    );
    assert.ok(html.includes('<div class="ws-subtask-row">'));
    assert.match(html, /<button type="button" class="ws-subtask-main">/);
    assert.match(html, /class="ws-agent-pill-mini ws-subtask-agent"/);
    assert.ok(html.includes('ws-brand-badge ws-sheen-running'));
    assert.doesNotMatch(
      html,
      /<button[^>]*>(?:(?!<\/button>)[\s\S])*<button/,
      'subtask rows must not nest buttons'
    );
  });

  it('reuses the waiting and failed corner dots on subtask agents', () => {
    const child = makeTask({ id: 'TASK-3', title: 'Child' });
    for (const [status, dot] of [['waiting', 'waiting'], ['failed', 'failed']] as const) {
      const worker = makeWorker({ workerId: 'wrk_' + status, taskId: child.id, status });
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          rawLocale: 'en',
          children: createElement(TaskSubtaskRow, {
            task: child,
            worker,
            onOpenAgentSession: noop,
          }),
        })
      );
      assert.ok(html.includes(`ws-corner-dot ${dot}`), status);
      assert.doesNotMatch(html, /ws-sheen-running/);
    }
  });

  it('marks MILE-N rows and parent tasks as milestones with distinct classes and icon', () => {
    const milestone = makeTask({ id: 'MILE-4', title: 'Release', status: 'in_progress' });
    const child = makeTask({ id: 'TASK-8', title: 'Ship', parentTaskId: 'MILE-4' });
    const parent = makeTask({ id: 'TASK-9', title: 'Implicit parent' });
    const nested = makeTask({ id: 'TASK-10', title: 'Nested', parentTaskId: 'TASK-9' });
    const worker = makeWorker({ workerId: 'wrk_ship', taskId: 'TASK-8', status: 'running' });
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        rawLocale: 'zh-CN',
        children: createElement(TasksTab, {
          snapshot: snapshot([milestone, child, parent, nested], [worker]),
          onOpenAgentSession: noop,
          onOpenExternal: noop,
          onOpenFile: noop,
        }),
      })
    );
    assert.match(html, /class="ws-task-row[^"]*ws-milestone-row/);
    assert.match(html, /class="ws-task-id ws-milestone-id"/);
    assert.match(html, /class="ws-milestone-badge" title="里程碑"/);
    assert.ok(html.includes('>MILE-4</span>'));
    assert.ok(html.includes('ws-milestone-row'));
    assert.equal(html.split('ws-milestone-row').length - 1, 2);
  });

  it('keeps a childless MILE-N row non-milestone after explicit cancellation', () => {
    const cancelled = makeTask({ id: 'MILE-7', title: 'Cancelled milestone', fields: { milestone: false } });
    const emptyFields = makeTask({ id: 'MILE-8', title: 'Empty fields milestone', fields: {} });
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        rawLocale: 'zh-CN',
        children: createElement(TasksTab, {
          snapshot: snapshot([cancelled, emptyFields]),
          onOpenAgentSession: noop,
          onOpenExternal: noop,
          onOpenFile: noop,
        }),
      })
    );
    assert.doesNotMatch(html, /ws-milestone-row/);
    assert.doesNotMatch(html, /ws-milestone-id/);
    assert.doesNotMatch(html, /ws-milestone-badge/);
  });

  it('keeps all 10 locale dictionaries symmetric for the milestone label', () => {
    for (const locale of SUPPORTED_LOCALES) {
      assert.ok(DICTIONARIES[locale]['tasks.milestone'].trim(), locale);
    }
    assert.equal(new Set(SUPPORTED_LOCALES).size, 10);
  });
});

if (hasChrome) it('expands milestone children and opens child agent sessions in Chrome', async (t) => {
  const { build } = await import('vite');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-milestone-ui-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, maxRetries: 3, force: true }));
  const tasks = [
    makeTask({ id: 'MILE-4', title: 'Release', status: 'in_progress' }),
    makeTask({ id: 'TASK-2', title: 'Ship build', status: 'in_progress', parentTaskId: 'MILE-4' }),
    makeTask({ id: 'TASK-9', title: 'Write docs', status: 'todo', parentTaskId: 'MILE-4' }),
    makeTask({ id: 'TASK-12', title: 'Implicit parent', status: 'todo' }),
    makeTask({ id: 'TASK-13', title: 'Implicit child', status: 'todo', parentTaskId: 'TASK-12' }),
    makeTask({ id: 'MILE-15', title: 'Cancelled milestone', status: 'todo', fields: { milestone: false } }),
  ];
  const workers = [
    makeWorker({ workerId: 'wrk_2', taskId: 'TASK-2', provider: 'codex', status: 'running' }),
    makeWorker({ workerId: 'wrk_9', taskId: 'TASK-9', provider: 'claude', status: 'waiting' }),
  ];
  const snap = snapshot(tasks, workers);
  const probe = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { I18nProvider } from '../../ui/i18n/index.ts';
    import { TasksTab } from '../../ui/components/TasksTab.tsx';
    const snap = ${JSON.stringify(snap)};
    const tick = () => new Promise(resolve => setTimeout(resolve, 50));
    const check = (ok, name) => { if (!ok) throw Error(name + ' ' + document.body.innerHTML.slice(-500)); };
    const rowByText = (selector, text) =>
      [...document.querySelectorAll(selector)].find(el => el.textContent.includes(text));
    async function run() {
      const root = createRoot(document.getElementById('root'));
      root.render(React.createElement(I18nProvider, { rawLocale: 'en' },
        React.createElement(TasksTab, {
          snapshot: snap,
          onOpenExternal() {},
          onOpenFile() {},
          onOpenAgentSession(worker) { window.openedWorker = worker; },
        })));
      await tick();
      const mileRow = rowByText('.ws-task-row', 'MILE-4');
      check(mileRow && mileRow.classList.contains('ws-milestone-row'), 'mile row');
      check(mileRow.querySelector('.ws-milestone-id')?.textContent === 'MILE-4', 'mile id');
      check(mileRow.querySelector('.ws-milestone-badge[title="Milestone"]'), 'mile badge');
      check(rowByText('.ws-task-row', 'TASK-12')?.classList.contains('ws-milestone-row'), 'implicit parent');
      check(!rowByText('.ws-task-row', 'MILE-15')?.classList.contains('ws-milestone-row'), 'cancelled MILE row');
      mileRow.click();
      await tick();
      const shipRow = rowByText('.ws-subtask-row', 'TASK-2');
      check(shipRow, 'expanded child row');
      const agent = shipRow.querySelector('.ws-subtask-agent');
      check(agent, 'child agent pill');
      check(agent.querySelector('.ws-brand-badge.ws-sheen-running img'), 'running sheen');
      check(!shipRow.querySelector('button button'), 'nested button');
      const docsRow = rowByText('.ws-subtask-row', 'TASK-9');
      check(docsRow?.querySelector('.ws-subtask-agent .ws-corner-dot.waiting'), 'waiting dot');
      docsRow.querySelector('.ws-subtask-agent').click();
      await tick();
      check(window.openedWorker?.workerId === 'wrk_9', 'opened waiting worker');
      check(rowByText('.ws-task-row', 'MILE-4').classList.contains('expanded'), 'agent click bubbled');
      rowByText('.ws-subtask-row', 'TASK-2').querySelector('.ws-subtask-agent').click();
      await tick();
      check(window.openedWorker?.workerId === 'wrk_2', 'opened running worker');
      document.querySelectorAll('.ws-seg button')[1].click();
      await tick();
      const card = [...document.querySelectorAll('.ws-board-card')]
        .find(el => el.querySelector('.ws-milestone-id')?.textContent === 'MILE-4');
      check(card && card.classList.contains('ws-milestone-card'), 'board milestone card');
      document.body.textContent = 'PASS';
    }
    run().catch(error => { document.body.textContent = 'FAIL ' + error; });
  `;
  const entry = path.resolve(import.meta.dirname, 'milestone-ui-probe.tsx');
  const output = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'milestone-ui-probe',
      enforce: 'pre',
      resolveId: (id) => id === entry ? entry : null,
      load: (id) => id === entry ? probe : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'MilestoneUiProbe' } },
  });
  assert.ok(Array.isArray(output));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="probe.js"></script>');
  const html = dumpDom(page, 30000, '--virtual-time-budget=5000');
  assert.match(html.slice(0, 500), /<body>PASS<\/body>/);
});
