import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { dumpDom, hasChrome } from './fixtures/chrome.js';

// Exercise the real sidebar with controllable host events and delayed tool responses.
const bridge = `
  export const applyDocumentTheme = () => {}, applyHostStyleVariables = () => {};
  export class App {
    async connect() { window.bridge = this; window.dispatchEvent(new Event("bridge-ready")); }
    getHostContext() { return { locale: 'en' }; }
    getHostCapabilities() { return { message: {} }; }
    callServerTool({ name, arguments: args }) {
      if (window.delivery) return window.delivery(name, args);
      if (name === 'app_switch_workstream') {
        window.workstreamCalls.push(['switch', args]);
        if (window.switchBusy) {
          return { isError: true, content: [{ type: 'text', text: 'Cannot switch workstreams while "Alpha" has running or pending workers: wrk_1' }] };
        }
        const nameById = { ws_a: 'Alpha', ws_b: 'Beta' };
        const activeId = args.workstreamId;
        window.snapshot = { ...window.snapshot,
          workstream: { id: activeId, name: nameById[activeId] },
          workstreams: (window.snapshot.workstreams ?? []).map(s => ({ ...s, active: s.id === activeId })) };
        return { structuredContent: window.snapshot };
      }
      if (name === 'app_create_workstream') {
        window.workstreamCalls.push(['create', args]);
        const id = 'ws_' + String(args.name).toLowerCase();
        const summary = { id, name: args.name, description: args.description, active: args.activate !== false,
          createdAt: '', updatedAt: '', incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0 };
        window.snapshot = { ...window.snapshot,
          workstream: { id, name: args.name, description: args.description },
          workstreams: [...(window.snapshot.workstreams ?? []).map(s => ({ ...s, active: false })), summary] };
        return { structuredContent: window.snapshot };
      }
      if (name === 'app_list_prs') {
        return args.forceRefresh ? { isError: true, content: [{ type: 'text', text: 'list offline' }] }
          : { structuredContent: { repo: 'org/one', prs: [{ number: 7, title: 'one', state: 'OPEN', repo: 'one', headRefOid: 'a'.repeat(40) }] } };
      }
      if (name === 'app_merge_pr') {
        window.mergeArgs = args;
        return { isError: true, content: [{ type: 'text', text: 'merge queued' }] };
      }
      if (name === 'app_merge_and_verify') {
        window.inboxMerges.push(args);
        return { structuredContent: { ok: true, mergedPrs: [7] } };
      }
      if (name === 'app_answer_question') window.recordedAnswer = args;
      if (name === 'app_update_worker_profile') {
        return new Promise(resolve => window.saves.push({ args, resolve }));
      }
      if (name === 'app_get_snapshot') {
        if (window.race && args.workspaceRoot === '/a') {
          return new Promise(resolve => { window.resolver = resolve; });
        }
        if (window.race && !args.workspaceRoot) {
          return { structuredContent: { ...window.snapshot, requiresProjectConfirmation: true,
            state: { ...window.snapshot.state, workspaceRoot: '/b', initialized: true } } };
        }
        return { structuredContent: window.snapshot };
      }
      return { structuredContent: { projects: [] } };
    }
  }`;

const probe = `
  import '../../ui/main';
  const check = (ok, name) => { if (!ok) throw Error(name); };
  const tick = () => new Promise(resolve => setTimeout(resolve, 40));
  const all = selector => [...document.querySelectorAll(selector)];
  const click = async (selector, index = 0) => {
    const el = all(selector).at(index);
    check(el, "missing " + selector + document.body.innerText.slice(-160));
    el.click();
    await tick();
  };
  const settings = async () => {
    await click('.ws-plus-wrap > button');
    await click('[data-view="settings"]');
    check(document.querySelector('fieldset'), 'settings not open');
  };
  window.saves = [];
  window.workstreamCalls = [];
  const show = async (root, initialized, mode = 'default') => {
    window.snapshot = {
      state: { workspaceRoot: root, initialized, title: root, taskSource: 'native', githubProject: {} },
      profiles: { defaultProfile: { provider: 'droid', model: 'm', reasoningEffort: 'high' },
        roleOverrides: {}, uiLanguage: 'en', delegationMode: mode },
      knownProjects: [{ workspaceRoot: '/a', title: 'A' }],
      ledger: { history: [], progressEstimate: 0 }, tasks: [], workers: [], waitingTaskIds: [],
      threads: [], sharedFiles: [], pendingQuestions: [], attentionItems: [], handoffs: {},
      detectedClis: ['droid','codex'].map(provider => ({provider, label: provider, available: true, suggestedModels: ['m']})),
    };
    window.bridge.ontoolresult({ structuredContent: window.snapshot });
    await tick();
  };
  async function run() {
    await tick();
    await show('', false);
    await settings();
    check(document.querySelector('fieldset').disabled, 'unbound');
    window.race = true;
    await click('.ws-known-project');
    await tick();
    window.race = false;
    window.snapshot = { ...window.snapshot, state: { ...window.snapshot.state, workspaceRoot: '/a', initialized: true } };
    window.resolver({ structuredContent: window.snapshot });
    await tick();
    check(document.querySelector('.ws-card-path')?.textContent === '/a', 'explicit selection beats discovery');
    await show('/fresh', false);
    await settings();
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme;
      const controls = all('fieldset button');
      check(controls.length > 6 && controls.every(b => b.matches(':disabled')), 'project read-only');
      const language = document.querySelector('.ws-select-trigger');
      check(language.matches(':enabled'), 'language available');
      const focus = document.createElement('div');
      document.body.append(focus);
      for (const name of ['ws-search-box','ws-filter-search','ws-select-search','ws-composer-box','ws-decision-custom']) {
        focus.className = name;
        focus.innerHTML = name === 'ws-composer-box' ? '<textarea></textarea>' : '<input>';
        if (name === 'ws-decision-custom') focus.firstChild.className = 'ws-decision-input';
        const input = focus.firstChild;
        const styles = () => [focus, input].map(el => {
          const s = getComputedStyle(el);
          return [s.borderColor, s.boxShadow].join();
        }).join();
        const before = styles();
        input.focus();
        check(input.matches(':focus-visible') && styles() === before &&
          [focus,input].every(el => getComputedStyle(el).outlineStyle === 'none'), theme + name);
        if (name === 'ws-composer-box') check(getComputedStyle(focus).boxShadow !== 'none', 'floating shadow');
      }
      focus.innerHTML = '<button class="ws-send-btn">Send</button><a href="#">Link</a>';
      for (const el of [...focus.children, language]) {
        el.focus();
        const s = getComputedStyle(el);
        check(el.matches(':focus-visible') && s.outlineWidth === '2px' && s.outlineStyle === 'solid', theme + el.tagName);
      }
      focus.remove();
      await click('.ws-select-trigger');
      check(language.matches('.open') && getComputedStyle(language).boxShadow !== 'none', 'open select');
      await click('.ws-select-trigger');
    }
    await click('.ws-select-trigger');
    await click('.ws-select-item', 2);
    check(saves[0].args.uiLanguage === 'zh-CN', 'language save');
    saves[0].resolve({ isError: true });
    await tick();
    const failed = () => document.querySelector('.ws-toast')?.textContent.includes('Could not save');
    check(document.documentElement.lang === 'en' && failed(), 'language rollback');
    await show('/a', true);
    const task = { id: 'TASK-1', title: 'Task', status: 'todo', links: [], updatedAt: '2026-12-29' };
    const worker = { workerId: 'w', taskId: task.id, title: 'Run', provider: 'codex', model: 'long-model-name-for-a-narrow-sidebar', reasoningEffort: 'high', serviceTier: 'fast', status: 'completed', createdAt: task.updatedAt };
    window.snapshot = { ...window.snapshot, tasks: [task], workers: [worker] };
    window.bridge.ontoolresult({ structuredContent: window.snapshot });
    await tick();
    await click('.ws-dtab');
    await click('.ws-task-row .ws-task-status');
    check(document.querySelector('.ws-task-row.expanded') && !all('.ws-status-menu').length, 'read-only list status');
    await click('.ws-seg button', 1);
    const board = document.querySelector('.ws-board');
    const item = board.querySelector('.ws-board-card');
    check(!item.draggable && getComputedStyle(item).cursor !== 'pointer' && !item.querySelector('.ws-status-btn'), 'read-only board');
    board.scrollLeft = 80;
    check(board.scrollLeft > 0, 'horizontal board scroll');
    const messages = [];
    let stored = { ...worker };
    let reads = 0;
    let readFailed = false;
    let confirmSend;
    window.delivery = (name, args) => {
      if (name === 'app_get_worker_transcript') {
        reads++;
        if (readFailed) return { isError: true };
        return { structuredContent: { worker: { ...stored }, transcript: { rounds: [], metrics: {} } } };
      }
      if (name === 'app_send_worker_message') {
        messages.push(args);
        if (messages.length === 1) return { isError: true };
        if ('serviceTier' in args) stored.serviceTier = args.serviceTier ?? undefined;
        const reply = { structuredContent: { worker: { ...stored } } };
        if (messages.length === 4) return new Promise(resolve => { confirmSend = () => resolve(reply); });
        return reply;
      }
      if (name === 'app_get_snapshot' && readFailed) return { isError: true };
      return { structuredContent: window.snapshot };
    };
    await click('.ws-board-card .ws-task-status');
    check(document.querySelector('.ws-dtab.active').textContent.includes(worker.title), 'card opens worker');
    const speed = '.ws-composer-foot .ws-select-trigger[aria-label^="Speed"]';
    const composer = document.querySelector('.ws-composer-box');
    composer.style.width = '240px';
    check(document.querySelector(speed)?.title === 'Fast' && composer.scrollWidth <= composer.clientWidth,
      'narrow composer shows current speed without overflow');
    const send = async () => {
      const input = document.querySelector('.ws-composer-box textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'continue');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await tick();
      await click('.ws-send-btn');
    };
    await click(speed);
    await click('.ws-select-item', 2);
    await send();
    check(messages[0].serviceTier === 'ultrafast' && composer.querySelector('textarea').value === 'continue' &&
      document.querySelector(speed).title === 'Ultrafast', 'retry keeps speed and draft');
    await click('.ws-send-btn');
    check(messages[1].serviceTier === 'ultrafast' && document.querySelector(speed).title === 'Ultrafast', 'speed saved');
    await click(speed);
    await click('.ws-select-item', 0);
    readFailed = true;
    const beforeReset = reads;
    await send();
    check(messages[2].serviceTier === null && stored.serviceTier === undefined && reads > beforeReset &&
      !document.querySelector('.ws-send-error') && document.querySelector(speed).title === 'Default',
      'reset accepted despite failed reads');

    // A completed tab has stopped polling. An external resume must wake it, even if the first read fails.
    const publish = async (status, serviceTier) => {
      stored = { ...stored, status, serviceTier, updatedAt: new Date().toISOString() };
      window.snapshot = { ...window.snapshot, workers: [{ ...stored }] };
      window.bridge.ontoolresult({ structuredContent: window.snapshot });
      await tick();
    };
    await publish('completed', 'fast');
    const completed = window.snapshot;
    check(document.querySelector(speed).title === 'Fast', 'idle session follows the latest snapshot');
    await publish('running', 'flex');
    check(document.querySelector(speed).title === 'Flex', 'external resume changes speed even before transcript recovery');
    const beforePoll = reads;
    readFailed = false;
    await new Promise(resolve => setTimeout(resolve, 2150));
    check(reads > beforePoll && document.querySelector(speed).title === 'Flex' &&
      document.querySelector('.ws-stop-btn'), 'resumed session restarts transcript polling');
    readFailed = true;
    window.bridge.ontoolresult({ structuredContent: completed });
    await tick();
    check(document.querySelector(speed).title === 'Flex', 'a late completed snapshot cannot roll back the resume');
    readFailed = false;

    await click(speed);
    await click('.ws-select-item', 1);
    await send();
    await click(speed);
    await click('.ws-select-item', 2);
    await publish('running', 'fast');
    confirmSend();
    await tick();
    check(messages[3].serviceTier === 'fast' && document.querySelector(speed).title === 'Ultrafast',
      'a snapshot and late confirmation must keep a newer selection');
    await click('.ws-dtab.active .ws-dtab-close');
    stored = { ...worker, provider: 'droid' };
    window.snapshot = { ...window.snapshot, workers: [stored] };
    window.bridge.ontoolresult({ structuredContent: window.snapshot });
    await tick();
    await click('.ws-dtab');
    await click('.ws-seg button', 1);
    await click('.ws-board-card .ws-task-status');
    check(!document.querySelector(speed), 'other providers hide speed');
    await send();
    check(!('serviceTier' in messages[4]), 'other providers omit speed');
    window.delivery = null;
    await click('.ws-dtab.active .ws-dtab-close');
    await click('.ws-plus-wrap > button');
    await click('[data-view="prs"]');
    const fontTargets = [document.body, document.getElementById('root'), document.querySelector('.ws-pr-split > button')];
    // Let Chrome resolve platform aliases (e.g. BlinkMacSystemFont) on both sides.
    const reference = document.createElement('span');
    document.body.append(reference);
    const checkFonts = (stack, label) => {
      reference.style.fontFamily = stack;
      const expected = getComputedStyle(reference).fontFamily;
      for (const el of fontTargets) {
        const actual = getComputedStyle(el).fontFamily;
        check(actual === expected, label + ' ' + el.tagName + ': ' + actual);
      }
    };
    for (const theme of ['light', 'dark']) {
      const root = document.documentElement;
      root.dataset.theme = theme;
      root.style.setProperty('--font-sans', '"Host Sans", serif');
      checkFonts('"Host Sans", serif', theme + ' host font');
      root.style.removeProperty('--font-sans');
      checkFonts('-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
        theme + ' fallback font');
    }
    reference.remove();
    await click('.ws-pr-split button');
    check(window.mergeArgs.expectedHeadOid === 'a'.repeat(40) && window.mergeArgs.expectedRepo === 'org/one' && window.mergeArgs.prNumber === 7 &&
      document.body.innerText.includes('merge queued'), 'merge error or repository missing');
    await click('.ws-toolbar .ws-icon-btn');
    check(!all('.ws-pr-row').length && document.body.innerText.includes('list offline'), 'stale list on error');
    window.inboxMerges = [];
    const card = { id: 'q_1', owner: 'orchestrator', status: 'pending', questions: [
      { header: 'Review', question: 'Merge PR #7?', context: 'https://github.com/org/one/pull/7', options: ['Merge'] }
    ] };
    const bind = async (repo, pending = card) => {
      window.snapshot = { ...window.snapshot, pendingQuestions: [pending],
        state: { ...window.snapshot.state, githubProject: { enabled: true, owner: 'org', repo } } };
      window.bridge.ontoolresult({ structuredContent: window.snapshot });
      await tick();
    };
    await bind('one');
    await click('.ws-dtab', 2);
    check(document.body.innerText.includes('org/one #7'), 'approval target absent');
    const enter = el => {
      el.focus();
      check(document.activeElement === el, 'focus failed');
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    };
    const nav = document.createElement('nav');
    nav.innerHTML = '<button>More views</button><button role="menuitem">Tasks</button><dialog open><button>Cancel</button></dialog>';
    document.body.append(nav);
    for (const el of [...nav.querySelectorAll('button'), document.querySelector('.ws-decision-option')]) {
      enter(el);
      await tick();
      check(!window.inboxMerges.length && !window.recordedAnswer, 'Enter outside the decision submitted an answer');
    }
    nav.remove();
    const inbox = document.querySelector('.ws-inbox-root');
    inbox.focus();
    for (const init of [{ isComposing: true }, { repeat: true }, { ctrlKey: true }]) {
      inbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
    }
    await tick();
    check(!window.inboxMerges.length && !window.recordedAnswer, 'modified Enter submitted an answer');
    await bind('two');
    enter(document.querySelector('.ws-inbox-root'));
    await tick();
    check(!window.inboxMerges.length && window.recordedAnswer?.questionSetId === 'q_1', 'cross-repo approval');
    await bind('one');
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 1 && window.inboxMerges[0].expectedRepo === 'org/one' &&
      window.inboxMerges[0].prNumbers.join() === '7', 'approval identity lost');
    const background = { ...card, id: 'q_2', prUrls: ['https://github.com/org/one/pull/7'], questions: [
      { header: '审批', question: 'org/one#8 尚未审查，是否合并 PR #7？', context: '', options: ['合并', '暂缓'] }
    ] };
    window.snapshot = { ...window.snapshot, pendingQuestions: [background] };
    window.bridge.ontoolresult({ structuredContent: window.snapshot });
    await tick();
    check(document.querySelector('.ws-decision-evidence')?.textContent.trim() === 'org/one #7', 'wrong approval preview');
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 2 && window.inboxMerges[1].questionSetId === 'q_2' &&
      window.inboxMerges[1].prNumbers.join() === '7' && window.inboxMerges[1].answers[0].answer === '合并',
      'unreviewed background PR sent for merge');
    const present = (id, ...questions) => bind('one', { ...card, id, questions });
    const typeReply = async (reply, index = 0) => {
      const input = all('.ws-decision-input')[index];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, reply);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await tick();
    };
    for (const reply of ['可以合并吗', 'PR #7 是否合并']) {
      await present('custom-' + reply, card.questions[0]);
      await typeReply(reply);
      await click('.ws-decision-confirm');
      check(window.inboxMerges.length === 2 && window.recordedAnswer.answers[0].answer === reply,
        'question treated as approval: ' + reply);
    }
    const choice = { header: '审批', question: '是否合并？', context: '', options: ['合并 org/one#7', '合并 org/one#8'] };
    for (const multiSelect of [undefined, false]) {
      await present('single-' + multiSelect, { ...choice, multiSelect });
      await click('.ws-decision-option', 0);
      await click('.ws-decision-option', 1);
      await click('.ws-decision-confirm');
      const last = window.inboxMerges.at(-1);
      check(last.questionSetId === 'single-' + multiSelect && last.prNumbers.join() === '8' &&
        last.answers[0].answer === choice.options[1], 'single choice accumulated selections');
    }
    await present('multi', { ...choice, multiSelect: true });
    check(document.querySelector('.ws-decision-confirm').disabled, 'implicit multi-select approval');
    for (const index of [0, 1, 1, 1]) await click('.ws-decision-option[role="checkbox"]', index);
    await click('.ws-decision-confirm');
    const multi = window.inboxMerges.at(-1);
    check(window.inboxMerges.length === 5 && multi.questionSetId === 'multi' && multi.prNumbers.join() === '7,8' &&
      multi.answers[0].answer.join() === choice.options.join(), 'wrong multi-select scope');
    const stale = { ...card, id: 'stale', questions: [{ ...choice, options: ['合并 PR #7', '合并 org/one#7'] }] };
    await bind('two', stale);
    await click('.ws-decision-option', 0);
    await bind('one', stale);
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === 'stale',
      'unselected option supplied a repository after rebinding');
    const first = { ...choice, question: '合并 org/one#7？', options: ['合并'] };
    const veto = '暂缓合并 org/one#7';
    const second = { ...choice, question: '还有其他要求？', options: ['继续'] };
    for (const [id, reply] of [
      ['custom-hold', veto], ['option-hold', null], ['global', '先暂缓合并'],
      ['hold-zh', '暂缓合并所有 PR，等 PR #8 审完'], ['hold-en', 'Hold all PR merges until PR #8 is reviewed'],
    ]) {
      await present(id, first, reply ? second : { ...second, options: [veto] });
      if (reply) await typeReply(reply, 1);
      await click('.ws-decision-confirm');
      check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === id &&
        window.recordedAnswer.answers[1].answer === (reply || veto), 'missed veto ' + id);
    }
    await present('global-background', first, { ...second, context: '另有 PR #8 待审查' });
    await typeReply('暂缓合并所有 PR', 1);
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === 'global-background',
      'background PR narrowed a global veto');
    await bind('one', { ...card, id: 'conflicting-link', prUrls: ['https://github.com/org/one/pull/7'],
      questions: [{ ...first, question: '是否合并？', context: 'PR 8 已通过评审' }] });
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === 'conflicting-link',
      'frozen link overrode a different PR in context');
    await present('separate', first, { ...second, options: ['暂缓合并 org/one#8'] });
    await click('.ws-decision-confirm');
    check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === 'separate',
      'hold on another PR did not veto the card');
    for (const reply of ['否 (Recommended)', '否。', 'No.', '继续']) {
      const id = 'confirm-' + reply;
      await present(id, first, { ...second, question: '确认现在执行以上操作？', options: [reply, '是'] });
      await click('.ws-decision-confirm');
      check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === id &&
        window.recordedAnswer.answers[1].answer === reply, 'mixed card or changed confirmation: ' + reply);
    }
    for (const [only, other] of [['仅合并 PR #7', '合并 org/one#8'], ['Merge only PR #7', 'Merge org/one#8']]) {
      await present(only, { ...first, options: [only] }, { ...second, question: '合并 org/one#8？', options: [other] });
      await click('.ws-decision-confirm');
      check(window.inboxMerges.length === 5 && window.recordedAnswer.questionSetId === only,
        'expanded exclusive answer: ' + only);
    }
    await present('all-approved', first, { ...first, question: '合并 org/one#8？' });
    await click('.ws-decision-confirm');
    const approved = window.inboxMerges.at(-1);
    check(window.inboxMerges.length === 6 && approved.questionSetId === 'all-approved' &&
      approved.expectedRepo === 'org/one' && approved.prNumbers.join() === '7,8', 'lost unanimous approval');
    const recommended = '合并 PR #174 和 PR #175 (Recommended)';
    await present('recommended', { ...first, question: '是否合并 org/one#174 和 org/one#175？', options: [recommended] });
    await click('.ws-decision-confirm');
    const batch = window.inboxMerges.at(-1);
    check(window.inboxMerges.length === 7 && batch.questionSetId === 'recommended' &&
      batch.prNumbers.join() === '174,175' && batch.answers[0].answer === recommended, 'lost recommended batch');
    const wave = { ...first, options: ['执行本波次', '合并 org/one#7'],
      mergeAction: { optionIndex: 0, repo: 'Org/ONE', prNumbers: [178, 179] } };
    await present('wave', wave);
    check(document.querySelector('.ws-decision-evidence')?.textContent.trim() === 'org/one #178, #179',
      'structured approval preview');
    await click('.ws-decision-confirm');
    const merged = window.inboxMerges.at(-1);
    check(window.inboxMerges.length === 8 && merged.questionSetId === 'wave' && !merged.taskId &&
      merged.expectedRepo === 'org/one' && merged.prNumbers.join() === '178,179', 'structured wave without task');
    const expectForwarded = async id => {
      await click('.ws-decision-confirm');
      check(window.inboxMerges.length === 8 && window.recordedAnswer.questionSetId === id, 'merged ' + id);
    };
    await present('other-option', wave);
    await click('.ws-decision-option', 1);
    await expectForwarded('other-option');
    await present('typed-label', wave);
    await typeReply('  ');
    check(document.querySelector('.ws-decision-confirm').disabled, 'blank draft selected the default option');
    await typeReply(wave.options[0]);
    await expectForwarded('typed-label');
    await present('mixed-wave', wave, first);
    await expectForwarded('mixed-wave');
    await present('rebound-wave', wave);
    await bind('two', { ...card, id: 'rebound-wave', questions: [wave] });
    await expectForwarded('rebound-wave');

    for (const [action, answer, stale] of [
      ['local_merge', '合并到 main', true], ['accept', '验收通过', true], ['accept', '验收通过', false],
    ]) {
      const git = action === 'local_merge';
      const task = { id: 'TASK-1', title: 'Delivery', status: 'in_review', links: [], fields: {} };
      const pending = { ...card, id: action + stale, taskId: task.id, prUrls: [],
        questions: [{ header: 'Delivery', question: 'Ready?', context: '', options: [answer] }] };
      const before = { ...window.snapshot, tasks: [task], pendingQuestions: [pending],
        workers: [{ workerId: 'wrk_done', taskId: task.id, role: 'implementation', status: 'completed', branchName: 'ws/wrk_done' }],
        capabilities: { hasGitRepo: git, hasGitWorktree: git, defaultBranch: git ? 'main' : null, hasGitHubRemote: false } };
      const disk = structuredClone(before);
      const calls = [];
      window.delivery = (name, args) => {
        // Ignore background polling outside the submission.
        if (name !== 'app_get_snapshot' || (calls.length && calls.at(-1) !== name)) calls.push(name);
        if (name === 'app_merge_and_verify') {
          check(args.action === action && args.questionSetId === pending.id, 'wrong delivery target');
          if (!stale) return { isError: true, content: [{ type: 'text', text: 'execution failed' }] };
          disk.tasks[0].links.push({ pr_url: 'https://github.com/org/one/pull/7' });
          return { isError: true, structuredContent: { ok: false, staleApproval: true, error: 'Review the linked pull request.' } };
        }
        if (name === 'app_answer_question') disk.pendingQuestions[0].status = 'answered';
        return { structuredContent: disk };
      };
      window.bridge.ontoolresult({ structuredContent: before });
      await tick();
      await click('.ws-decision-confirm');
      window.delivery = null;
      const status = disk.pendingQuestions[0].status;
      if (stale) {
        check(status === 'pending' && disk.tasks[0].status === 'in_review' &&
          calls.join() === 'app_merge_and_verify,app_get_snapshot', action + ' stale approval ' + status + ' ' + calls);
        check(document.querySelector('.ws-toast')?.textContent.includes('pull request') &&
          document.querySelector('.ws-decision-confirm:enabled'), action + ' missing notice or pending card');
      } else {
        check(status === 'answered' && calls.join() === 'app_merge_and_verify,app_answer_question,app_get_snapshot',
          'ordinary failure lost answer');
      }
    }

    await show('/a', true);
    await settings();
    check(!document.body.innerText.includes('Task source'), 'Projects v2 controls removed');
    check(!document.querySelector('.ws-workstream-switcher') && !document.querySelector('.ws-workstream-select'),
      'top workstream bar removed');
    window.snapshot = { ...window.snapshot,
      workstream: { id: 'ws_a', name: 'Alpha' },
      workstreams: [
        { id: 'ws_a', name: 'Alpha', active: true, createdAt: '', updatedAt: '', incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0 },
        { id: 'ws_b', name: 'Beta', active: false, createdAt: '', updatedAt: '', incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0 },
      ] };
    window.bridge.ontoolresult({ structuredContent: window.snapshot });
    await tick();
    const activeItem = () => document.querySelector('.ws-popover [data-workstream-id][data-active="true"]');
    await click('.ws-plus-wrap > button');
    check(activeItem()?.getAttribute('data-workstream-id') === 'ws_a' &&
      all('.ws-popover [data-workstream-id]').length === 2, 'workstream menu');
    check(document.querySelector('.ws-popover [data-action="new-workstream"]')?.textContent.includes('+ New Workstream'),
      'new workstream entry');
    check(document.querySelector('.ws-popover-divider'), 'workstream divider');
    window.switchBusy = true;
    await click('[data-workstream-id="ws_b"]');
    check(window.workstreamCalls[0]?.[0] === 'switch' && window.workstreamCalls[0][1].workstreamId === 'ws_b' &&
      window.workstreamCalls[0][1].workspaceRoot === '/a', 'switch args');
    check(document.querySelector('.ws-workstream-error')?.textContent.includes('running or pending workers'), 'busy error mapped');
    check(!document.querySelector('.ws-popover'), 'menu closed after busy response');
    await click('[data-action="dismiss-workstream-error"]');
    check(!document.querySelector('.ws-workstream-error'), 'busy error dismissed');
    window.switchBusy = false;
    await click('.ws-plus-wrap > button');
    await click('[data-workstream-id="ws_b"]');
    check(window.workstreamCalls.length === 2, 'switch count after success');
    await click('.ws-plus-wrap > button');
    check(activeItem()?.getAttribute('data-workstream-id') === 'ws_b' &&
      document.querySelector('.ws-toast')?.textContent.includes('Beta'),
      'switch applied ' + JSON.stringify([window.workstreamCalls.length,
        activeItem()?.getAttribute('data-workstream-id'), document.querySelector('.ws-toast')?.textContent,
        document.querySelector('.ws-workstream-error')?.textContent]));
    await click('[data-action="new-workstream"]');
    check(!document.querySelector('.ws-popover'), 'menu remained open for create');
    check(document.querySelector('.ws-workstream-dialog'), 'create dialog open');
    const modal = document.querySelector('.ws-workstream-dialog');
    check(modal instanceof HTMLDialogElement && modal.open && modal.matches(':modal'), 'create dialog not modal');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick();
    check(!document.querySelector('.ws-workstream-dialog'), 'Esc did not close create dialog');
    check(document.activeElement === document.querySelector('.ws-plus-wrap > button'),
      'Esc did not restore focus to plus button');
    await click('.ws-plus-wrap > button');
    await click('[data-action="new-workstream"]');
    check(document.querySelector('.ws-workstream-dialog'), 'create dialog reopen');
    await click('.ws-workstream-dialog-actions .primary');
    check(document.querySelector('.ws-workstream-dialog .ws-workstream-error')?.textContent.includes('Enter a workstream name.'), 'empty validation');
    const setValue = (el, value) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue(document.querySelector('#ws-workstream-name'), 'Alpha');
    await tick();
    await click('.ws-workstream-dialog-actions .primary');
    check(document.querySelector('.ws-workstream-dialog .ws-workstream-error')?.textContent.includes('already exists'), 'duplicate validation');
    setValue(document.querySelector('#ws-workstream-name'), 'Gamma');
    setValue(document.querySelector('#ws-workstream-description'), 'Cross-repo work');
    await tick();
    const nameInput = document.querySelector('#ws-workstream-name');
    nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await tick();
    const createCall = window.workstreamCalls.find(call => call[0] === 'create');
    check(createCall?.[1].name === 'Gamma' && createCall[1].description === 'Cross-repo work' &&
      createCall[1].activate === true && createCall[1].workspaceRoot === '/a', 'create args');
    check(!document.querySelector('.ws-workstream-dialog') && window.snapshot.workstream?.id === 'ws_gamma' &&
      document.querySelector('.ws-toast')?.textContent.includes('Gamma'), 'create applied');
    await click('.ws-plus-wrap > button');
    check(activeItem()?.getAttribute('data-workstream-id') === 'ws_gamma', 'created workstream active in menu');
    await click('.ws-plus-wrap > button');
    await show('/a', true);
    await click('fieldset .ws-select-trigger');
    await click('.ws-select-item', 1);
    const tier = 'fieldset .ws-select-trigger[aria-label="Speed · Default"]';
    await click(tier);
    await click('.ws-select-item', 1);
    await click('.ws-roles-toggle');
    await click('.ws-role-head .ws-select-trigger');
    await click('.ws-select-item', 2);
    const detail = document.querySelector('.ws-role-detail');
    detail.style.width = '125px';
    const compact = all('.ws-role-detail .ws-select-trigger.compact');
    check(compact.length === 3 && compact[2].matches(tier) && compact[2].getBoundingClientRect().top > compact[0].getBoundingClientRect().top &&
      detail.scrollWidth <= detail.clientWidth, 'role model, effort and speed wrap without overflow');
    await click(tier);
    await click('.ws-select-item', 3);
    await click('fieldset .primary');
    check(saves[1].args.defaultProfile.serviceTier === 'fast' &&
      saves[1].args.roleOverrides.research.serviceTier === 'flex', '默认档位与调研角色档位应独立保存');
    await click('.ws-mode-select', 2);
    await click('dialog .primary');
    check(saves[1].args.defaultProfile.provider === 'codex' && saves[2].args.delegationMode === 'extreme' &&
      saves.slice(1).every(s => s.args.workspaceRoot === '/a'), 'save targets');
    await click('.ws-mode-select', 1);
    check(document.querySelector('dialog'), 'pending confirmation');
    await show('/b', true);
    await settings();
    check(!document.querySelector('dialog') && !document.querySelector('.ws-roles-body') &&
      document.querySelector('fieldset .ws-select-trigger').title === 'droid', 'reset drafts');
    await show('/a', true, 'balanced');
    await settings();
    saves[1].resolve({});
    saves[2].resolve({ isError: true });
    await tick();
    check(!document.querySelector('.ws-toast') && all('.ws-mode-select')[1].matches('[aria-pressed=true]'),
      'stale responses after A-B-A');
    await click('fieldset .primary');
    saves[3].resolve({isError:true});
    await tick();
    check(failed() && document.querySelector('fieldset .primary').matches(':enabled'), 'worker error');
    await click('.ws-mode-select', 2);
    await click('dialog .primary');
    saves[4].resolve({isError:true});
    await tick();
    check(failed() && all('.ws-mode-select')[1].matches('[aria-pressed=true]'), 'mode rollback');
    await click('.ws-select-trigger');
    await click('.ws-select-item', 2);
    window.snapshot.profiles.uiLanguage = 'zh-CN';
    saves[5].resolve({});
    await tick();
    window.snapshot = undefined;
    await click('.ws-card-head .ws-btn');
    check(document.documentElement.lang === 'zh-CN', 'confirmed language on disconnect');
    return 'PASS';
  }
  window.addEventListener('bridge-ready', () => run().catch(error => String(error)).then(result => document.body.textContent = result));
`;

if (hasChrome) it('checks Codex session and role speed controls, read-only task views, light/dark focus and fonts, read-only settings, stale approvals, save errors and A-B-A rebinding in Chrome', async (t) => {
  const { build } = await import('vite');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-settings-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const entry = path.resolve(import.meta.dirname, 'settings-probe.tsx');
  const output = await build({
    configFile: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    plugins: [{
      name: 'settings-probe', enforce: 'pre',
      resolveId: id => id === entry || id === '@modelcontextprotocol/ext-apps' ? id : null,
      load: id => id === entry ? probe : id === '@modelcontextprotocol/ext-apps' ? bridge : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'SettingsProbe' } },
  });
  assert.ok(Array.isArray(output));
  fs.writeFileSync(path.join(tmp, 'probe.js'), output[0].output[0].code);
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../ui/styles.css'), path.join(tmp, 'styles.css'));
  const page = path.join(tmp, 'probe.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="styles.css">' +
    '<div id="root"></div><script>window.onerror=m=>document.body.textContent=m;</script><script src="probe.js"></script>');
  const html = dumpDom(page, 30000, '--window-size=380,800', '--virtual-time-budget=11500');
  assert.match(html.slice(0, 400), /<body>PASS<\/body>/);
});
