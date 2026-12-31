import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMergeablePrNumbers,
  isMergeApprovalAnswer,
  resolveBackendAction,
  shouldRunBackendMerge,
  unhandledAnswers,
} from '../../ui/utils/inbox-actions';
import { AskQuestionItemSchema } from '../../core/server/schemas';
import { approvalRepository, isHoldAnswer } from '../../core/server/github/pr-approval';
import type { PendingQuestionSet, TaskRecord } from '../../ui/types';

type Question = PendingQuestionSet['questions'][number];

function question(partial: Partial<Question>): Question {
  return { header: '审批', question: '', context: '', options: [], ...partial };
}

function set(questions: Partial<Question>[], taskId: string | null = null): PendingQuestionSet {
  return {
    id: 'qs_1',
    owner: 'orchestrator',
    taskId,
    status: 'pending',
    questions: questions.map(question),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function task(id: string, links: TaskRecord['links']): TaskRecord {
  return {
    id,
    title: id,
    notes: '',
    status: 'in_review',
    stage: null,
    links,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function answers(s: PendingQuestionSet, ...picks: Array<string | string[]>) {
  return s.questions.map((q, i) => ({
    header: q.header,
    question: q.question,
    answer: picks[i] ?? q.options[0] ?? '',
  }));
}

const fromText = (text: string) => extractMergeablePrNumbers(set([{ question: text }]), []);

describe('extractMergeablePrNumbers', () => {
  it('reads a single PR', () => {
    assert.deepEqual(fromText('PR #104 CI 通过，是否合并？'), [104]);
    assert.deepEqual(fromText('Merge PR#7 now?'), [7]);
    assert.deepEqual(fromText('是否合并 #105？'), [105]);
    assert.deepEqual(fromText('#105 可以合并了吗'), [105]);
  });

  it('reads a wave of PRs', () => {
    assert.deepEqual(fromText('合并 PR #104 和 #105？'), [104, 105]);
    assert.deepEqual(fromText('合并 PR #68 & #69？'), [68, 69]);
    assert.deepEqual(fromText('Merge PRs #68, #69, and #70?'), [68, 69, 70]);
    assert.deepEqual(fromText('PR #104、#105 与 #106 均已通过'), [104, 105, 106]);
    assert.deepEqual(fromText('PR #104 和 105 合并'), [104, 105]);
    assert.deepEqual(fromText('合入 #104 & #105'), [104, 105]);
  });

  it('reads /pull/N links from detailedContext', () => {
    const s = set([
      {
        question: '是否合并？',
        detailedContext: '见 https://github.com/o/r/pull/88 与 https://github.com/o/r/pull/89',
      },
    ]);
    assert.deepEqual(extractMergeablePrNumbers(s, []), [88, 89]);
  });

  it('ignores issue, task and count numbers', () => {
    assert.deepEqual(fromText('TASK-53 合并后关闭 issue #12'), []);
    assert.deepEqual(fromText('合并吗？本次改了 3 个文件'), []);
    assert.deepEqual(fromText('PR #104, 3 files changed'), [104]);
    assert.deepEqual(fromText('PR #104 和 issue #12'), [104]);
  });

  it('dedupes and keeps first-appearance order', () => {
    const s = set([
      { question: 'PR #105 和 PR #104', context: 'PR #104 依赖 PR #105', options: ['合并', '暂缓'] },
    ]);
    assert.deepEqual(extractMergeablePrNumbers(s, []), [105, 104]);
  });

  it('prefers merge options over prose, and ignores non-merge options', () => {
    const s = set([
      {
        question: '是否合并？',
        context: '依赖的 PR #101 已落地',
        options: ['合并 PR #104 和 #105', '关闭 PR #99'],
      },
    ]);
    assert.deepEqual(extractMergeablePrNumbers(s, []), [104, 105]);
  });

  it('takes context numbers only when the question and options name none', () => {
    const named = set([{ question: '合并 PR #104？', context: '另有 PR #99 尚未审查' }]);
    assert.deepEqual(extractMergeablePrNumbers(named, []), [104]);
    const unnamed = set([{ question: '是否合并本波次？', context: 'PR #104、PR #105 已通过' }]);
    assert.deepEqual(extractMergeablePrNumbers(unnamed, []), [104, 105]);
  });

  it('falls back to the pr_url links of the question task', () => {
    const tasks = [
      task('TASK-1', [{ pr_url: 'https://github.com/o/r/pull/1' }]),
      task('TASK-2', [
        { session_id: 'abc' },
        { pr_url: 'https://github.com/o/r/pull/42' },
        { url: { url: 'https://github.com/o/r/pull/7' } },
      ]),
    ];
    const s = set([{ question: '是否合并？', options: ['合并'] }], 'TASK-2');
    assert.deepEqual(extractMergeablePrNumbers(s, tasks), [42]);
    assert.deepEqual(extractMergeablePrNumbers(set([{ question: '是否合并？' }]), tasks), []);
  });
});

describe('isMergeApprovalAnswer', () => {
  it('accepts Chinese and English approvals', () => {
    for (const a of ['合并', '合入主干 (Recommended)', 'Merge now', '分别合并', '合并并保留分支']) {
      assert.equal(isMergeApprovalAnswer(a), true, a);
    }
    assert.equal(isMergeApprovalAnswer(['合并 PR #1', '合并 PR #2']), true);
  });

  it('rejects refusals and deferrals, even when they mention merging', () => {
    for (const a of [
      '暂缓合并',
      '不要合并',
      '不合并',
      '暂不合并',
      '先不合入',
      '取消合并',
      '拒绝',
      '稍后合并',
      '修复后再合并',
      '先审查再说',
      'Hold the merge',
      'Defer merge',
      "Don't merge",
      'Don’t merge',
      'Do not merge',
      'Not yet, merge tomorrow',
      'Skip',
      'Wait before merging',
      'Merge later',
      'Close without merging',
      '修复后合并',
      'CI 通过后合并',
      '合并，但先改文案',
      '除 #105 外全部合并',
      '解决合并冲突',
      'Merge after the tests pass',
    ]) {
      assert.equal(isMergeApprovalAnswer(a), false, a);
    }
  });

  it('returns false for unrelated answers', () => {
    for (const a of ['好的', 'Yes', 'Emergency rollback', '']) {
      assert.equal(isMergeApprovalAnswer(a), false, a);
    }
  });
});

describe('shouldRunBackendMerge', () => {
  const wave = set([
    {
      question: 'PR #104 和 #105 是否合并？',
      options: ['全部合并 (Recommended)', '仅合并 PR #104', '暂缓'],
    },
  ]);

  it('returns ordered PR numbers for an approval', () => {
    assert.deepEqual(shouldRunBackendMerge(wave, answers(wave), []), [104, 105]);
  });

  it('merges only the PRs the chosen answer names', () => {
    assert.deepEqual(shouldRunBackendMerge(wave, answers(wave, '仅合并 PR #104'), []), [104]);
    assert.deepEqual(shouldRunBackendMerge(wave, answers(wave, '合并 #105'), []), [105]);
  });

  it('returns [] when the answer declines or no PR is known', () => {
    assert.deepEqual(shouldRunBackendMerge(wave, answers(wave, '暂缓'), []), []);
    assert.deepEqual(shouldRunBackendMerge(wave, answers(wave, '先看看日志'), []), []);
    const noPr = set([{ question: '是否合并设计稿？', options: ['合并'] }]);
    assert.deepEqual(shouldRunBackendMerge(noPr, answers(noPr), []), []);
  });

  it('leaves an unclear scope to the Orchestrator', () => {
    for (const a of ['只合并 104', '仅合并第一个', '合并 #999', '合并 PR #104 和 106']) {
      assert.deepEqual(shouldRunBackendMerge(wave, answers(wave, a), []), [], a);
    }
  });

  it('requires approval without a hold anywhere in the set', () => {
    const s = set([
      { question: '合并 PR #104？', options: ['合并', '暂缓'] },
      { question: '合并 PR #105？', options: ['合并', '暂缓'] },
    ]);
    assert.deepEqual(shouldRunBackendMerge(s, answers(s, '合并', '暂缓'), []), []);
    assert.deepEqual(shouldRunBackendMerge(s, answers(s, '暂缓', '合并'), []), []);
    assert.deepEqual(shouldRunBackendMerge(s, answers(s, '合并 PR #104', '合并'), []), [104, 105]);
  });

  it('leaves a mixed merge and unrelated question card to the Orchestrator', () => {
    const s = set([
      { question: '合并 PR #104？', options: ['合并', '暂缓'] },
      { question: '下一步做哪个？', options: ['TASK-9', 'TASK-10'] },
    ]);
    assert.deepEqual(shouldRunBackendMerge(s, answers(s), []), []);
  });

  it('uses the task link fallback', () => {
    const tasks = [task('TASK-2', [{ pr_url: 'https://github.com/o/r/pull/42' }])];
    const s = set([{ question: '验收通过，是否合并？', options: ['合并', '暂缓'] }], 'TASK-2');
    assert.deepEqual(shouldRunBackendMerge(s, answers(s), tasks), [42]);
  });
});

describe('structured Inbox PR approvals', () => {
  const mergeAction = { optionIndex: 1, repo: 'Org/One', prNumbers: [178, 179] };
  const label = '执行本波次 (Recommended)';
  const q = { header: '审批', question: '是否合并 org/one#7？', context: '另有 PR #8', options: ['合并', label], mergeAction };
  const context = { state: { githubProject: { owner: 'ORG', repo: 'one' } }, tasks: [], workers: [] };

  it('validates bounds and unique positive PRs without rewriting the action', () => {
    const max = Array.from({ length: 20 }, (_, i) => i + 1);
    const valid = { ...q, multiSelect: false, mergeAction: { optionIndex: 0, repo: 'O.r_g-/a.b-c_d', prNumbers: max } };
    assert.deepEqual(AskQuestionItemSchema.parse(valid), valid);
    for (const patch of [
      ...[-1, 0.5, 2].map(optionIndex => ({ optionIndex })),
      ...['org', 'org/', '/one', 'org/one/two', 'org /one', 'org/one#7'].map(repo => ({ repo })),
      ...[[], [0], [-1], [1.5], [1, 1], [...max, 21]].map(prNumbers => ({ prNumbers })),
    ]) {
      assert.equal(AskQuestionItemSchema.safeParse({ ...q, mergeAction: { ...mergeAction, ...patch } }).success, false);
    }
    assert.equal(AskQuestionItemSchema.safeParse({ ...q, multiSelect: true }).success, false);
  });

  it('uses only exact choices and ordered targets, including overlapping questions without taskId', () => {
    const second = { ...q, question: '第二批？', mergeAction: { ...mergeAction, repo: 'org/ONE', prNumbers: [179, 4] } };
    const card = { ...set([q, second]), prUrls: ['https://github.com/org/two/pull/178'] };
    const picks = answers(card, label, [label]);
    const numbers = [178, 179, 4];
    assert.deepEqual(extractMergeablePrNumbers(card, []), numbers);
    assert.deepEqual(shouldRunBackendMerge(card, picks, []), numbers);
    const action = resolveBackendAction(card, picks, context);
    assert.deepEqual(action, { kind: 'pr', expectedRepo: 'org/one', prNumbers: numbers });
    assert.deepEqual(unhandledAnswers(action, card, picks), []);
    assert.equal(approvalRepository(card, numbers, picks), 'org/one');
    assert.equal(approvalRepository(card, [4, 178, 179], picks), null);
    assert.equal(resolveBackendAction(card, picks, { ...context, state: undefined }), null);
    assert.equal(resolveBackendAction(card, picks, { ...context, state: { githubProject: { owner: 'org', repo: 'two' } } }), null);
  });

  for (const [taskId, number, prompt] of [
    ['TASK-92', 189, 'PR #189 已在 Mac Studio 自托管 runner 实跑通过 620 项测试并获独立审查 PASS，是否合并到 main？'],
    ['TASK-93', 191, 'PR #191 已通过 gates 必需检查和独立审查 PASS，是否合并到 main？'],
  ] as const) {
    it(`requires mergeAction for the status-prefixed approval of PR #${number}`, () => {
      const repo = 'iceginqxf-rgb/harness-workstream';
      const current = { ...context, state: { githubProject: { owner: 'iceginqxf-rgb', repo: 'harness-workstream' } } };
      const original = {
        question: prompt, context: `https://github.com/${repo}/pull/${number}（目标分支 main）`,
        options: [`合并 PR #${number} (Recommended)`, '暂缓'],
      };
      const legacy = set([original], taskId);
      const picks = answers(legacy);
      assert.equal(resolveBackendAction(legacy, picks, current), null);
      assert.equal(approvalRepository(legacy, [number], picks), null);

      const action = { kind: 'pr', expectedRepo: repo, prNumbers: [number] };
      const simple = set([{ ...original, question: `是否合并 PR #${number}？` }], taskId);
      assert.deepEqual(resolveBackendAction(simple, answers(simple), current), action);

      const card = set([{ ...original, mergeAction: { optionIndex: 0, repo, prNumbers: [number] } }], taskId);
      assert.deepEqual(resolveBackendAction(card, picks, current), action);
      assert.equal(approvalRepository(card, [number], picks), repo);
      assert.equal(resolveBackendAction(card, picks, context), null);
      assert.equal(approvalRepository(card, [number + 1], picks), null);
      for (const rejected of [answers(card, '暂缓'), [{ ...picks[0], custom: true }]]) {
        assert.equal(resolveBackendAction(card, rejected, current), null);
        assert.equal(approvalRepository(card, [number], rejected), null);
      }
    });
  }

  it('never falls back to prose on rejected, ambiguous, mixed or cross-repository cards', () => {
    const card = set([q]);
    const exact = answers(card, label);
    function reject(s: PendingQuestionSet, picks: typeof exact) {
      assert.equal(resolveBackendAction(s, picks, context), null);
      assert.deepEqual(shouldRunBackendMerge(s, picks, []), []);
      assert.equal(approvalRepository(s, [178, 179], picks), null);
      assert.equal(approvalRepository(s, [7], picks), null);
    }
    for (const pick of ['合并', '合并 org/one#7', label + ' ', '执行本波次', [label, label], [label, '合并']]) {
      reject(card, answers(card, pick));
    }
    reject(card, [...exact, ...exact]);
    reject(card, []);
    reject(card, [{ ...exact[0], question: 'other' }]);
    reject(set([{ ...q, multiSelect: true }]), exact);
    reject(set([{ ...q, options: [label, label] }]), exact);
    const mixed = set([{ ...q, mergeAction: undefined }, q]);
    reject(mixed, answers(mixed, '合并', label));
    const cross = set([q, { ...q, mergeAction: { ...mergeAction, repo: 'org/two' } }]);
    reject(cross, answers(cross, label, label));
  });
});

describe('Inbox approval repository identity', () => {
  function route(card: PendingQuestionSet, repo?: string, answer: string | string[] = '合并', ...rest: (string | string[])[]) {
    return resolveBackendAction(card, answers(card, answer, ...rest), {
      state: { githubProject: { owner: repo ? 'org' : undefined, repo } },
      tasks: [task('TASK-1', [{ pr_url: 'https://github.com/org/two/pull/7' }])],
      workers: [],
    });
  }

  it('distinguishes questions without punctuation from affirmative answers', () => {
    const card = set([{ question: 'PR #7 是否合并？', context: 'https://github.com/org/one/pull/7', options: ['合并', '暂缓'] }]);
    for (const reply of [
      '可以合并吗', 'PR #7 是否合并', '合并呢', '合并么', '能否合并', '能不能合并', '可不可以合并',
      '要不要合并', '合并行不行', '合并?', '合并？', '也许可以合并', 'Maybe merge',
      ...'Can Could Should Would Is Are Do Does Will May'.split(' ').map(word => word + ' we merge PR #7'),
    ]) {
      assert.equal(isMergeApprovalAnswer(reply), false, reply);
      assert.equal(route(card, 'one', reply), null, reply);
      assert.equal(approvalRepository(card, [7], answers(card, reply)), null, reply);
    }
    for (const reply of ['可以合并', 'PR #7 可以合并', 'Merge now']) {
      assert.deepEqual(route(card, 'one', reply), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
    }
  });

  it('checks raw single-choice counts and limits multiple selection to persisted options', () => {
    const options = ['合并 org/one#7', '合并 org/one#8'];
    const q = { question: '是否合并？', options };
    for (const card of [set([q]), set([{ ...q, multiSelect: false }])]) {
      for (const picks of [options, [options[0], options[0]], []]) {
        assert.equal(route(card, 'one', picks), null);
        assert.equal(approvalRepository(card, picks === options ? [7, 8] : [7], answers(card, picks)), null);
      }
      const extra = [...answers(card, options[0]), ...answers(card, options[1])];
      assert.deepEqual(shouldRunBackendMerge(card, extra, []), []);
      assert.equal(approvalRepository(card, [7, 8], extra), null);
    }
    const multi = set([{ ...q, multiSelect: true }]);
    const picks = [...options, options[0]];
    assert.deepEqual(route(multi, 'one', picks), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7, 8] });
    assert.equal(approvalRepository(multi, [7, 8], answers(multi, picks)), 'org/one');
    assert.equal(approvalRepository(multi, [7], answers(multi, picks)), null);
    assert.equal(route(multi, 'one', [options[0], '合并 org/one#9']), null);
    const scoped = set([{ ...q, multiSelect: true, question: '是否合并 org/one#7？' }]);
    assert.equal(route(scoped, 'one', options), null);
    assert.equal(route(scoped, 'one', '可以合并'), null);
  });

  it('never adds an unreviewed background reference to the explicit merge request', () => {
    for (const background of ['org/one#8', 'PR #8', 'https://github.com/org/one/pull/8']) {
      const card = set([{ question: background + ' 尚未审查，是否合并 PR #7？', options: ['合并', '暂缓'] }]);
      card.prUrls = ['https://github.com/org/one/pull/7'];
      const selected = answers(card, '合并');
      assert.deepEqual(extractMergeablePrNumbers(card, []), [7]);
      assert.deepEqual(shouldRunBackendMerge(card, selected, []), [7]);
      assert.deepEqual(route(card, 'one'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
      assert.equal(approvalRepository(card, [7], selected), 'org/one');
      assert.equal(approvalRepository(card, [8, 7], selected), null);
      assert.equal(approvalRepository(card, [8], answers(card, '合并 PR #8')), null);
    }
  });

  it('does not use incidental mentions, ambiguous lists or unselected options as approvals', () => {
    for (const question of [
      'Merge PR #7, org/one#8', 'org/one#8 尚未审查，是否合并？', '是否合并 PR #7，org/one#8 尚未审查？',
      '合并 PR #7 或 org/one#8？', 'Merge PR #7, org/one#8 is pending review',
      '合并 PR #8，是否合并 PR #7？', 'Should we merge PR #7 or #8?',
    ]) {
      const card = set([{ question, options: ['合并', '暂缓'] }]);
      card.prUrls = ['https://github.com/org/one/pull/7'];
      assert.equal(route(card, 'one'), null, question);
      assert.equal(approvalRepository(card, [7], answers(card)), null, question);
    }
    const options = set([{ question: '是否合并？', options: ['合并 org/one#7', '合并 org/one#8'] }]);
    assert.equal(route(options, 'one'), null);
    assert.deepEqual(route(options, 'one', '合并 org/one#7'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
    assert.equal(approvalRepository(options, [7, 8], answers(options)), null);
    assert.equal(approvalRepository(options, [8], answers(options)), null);
  });

  it('requires the exact ordered scope and matches each answer to its stored question', () => {
    const card = set([
      { question: '合并 org/one#7 和 org/one#8？', options: ['全部合并', '仅合并 PR #7'] },
      { question: '是否合并 org/one#7？', options: ['合并'] },
    ]);
    const selected = answers(card);
    assert.equal(approvalRepository(card, [7, 8], selected), 'org/one');
    for (const request of [[7], [8, 7], [7, 8, 9], [7, 8, 8]]) {
      assert.equal(approvalRepository(card, request, selected), null);
    }
    assert.equal(approvalRepository(card, [7, 8], selected.slice().reverse()), null);
    assert.equal(approvalRepository(card, [7, 8], selected.slice(0, 1)), null);
    assert.equal(approvalRepository(card, [7, 8], answers(card, '仅合并 PR #7')), null);
    assert.equal(approvalRepository(card, [7], answers(card, '仅合并 PR #7')), 'org/one');
    assert.equal(approvalRepository(card, [9], answers(card, '合并 PR #9')), null);
    assert.equal(approvalRepository(card, [7, 8], answers(card, ['全部合并', '仅合并 PR #7'])), null);
    assert.equal(approvalRepository(card, [7], answers(card, '是否合并 PR #7？')), null);
  });

  it('requires a positive PR authorization for every reply, including confirmation questions', () => {
    const card = set([
      { question: '合并 org/one#7？', options: ['合并'] },
      { question: '确认现在执行以上操作？', options: ['否 (Recommended)', '是'] },
    ]);
    for (const reply of ['否 (Recommended)', '否。', 'No.', ' ；否！ (rEcOmMeNdEd), ']) {
      assert.equal(isHoldAnswer(reply), true, reply);
    }
    for (const reply of ['否 (Recommended)', '否。', 'No.', '是', 'TASK-9', '继续', 'Yes', 'Read the merge notes']) {
      assert.equal(route(card, 'one', '合并', reply), null, reply);
      assert.equal(approvalRepository(card, [7], answers(card, '合并', reply)), null, reply);
    }
  });

  it('checks every exclusive answer against all approved PRs regardless of question order', () => {
    const first = { question: '合并 org/one#7？', options: ['合并'] };
    const second = { question: '合并 org/one#8？', options: ['合并'] };
    const card = set([first, second]);
    for (const only of ['仅合并 PR #7', '只合并 PR #7', '只要合并 PR #7', 'Merge only PR #7', 'Just merge PR #7']) {
      const other = /merge/i.test(only) ? 'Merge org/one#8' : '合并 org/one#8';
      assert.equal(route(card, 'one', only, other), null, only);
      assert.equal(approvalRepository(card, [7, 8], answers(card, only, other)), null, only);
      assert.equal(route(set([second, first]), 'one', other, only), null, only);
      assert.deepEqual(route(set([first, first]), 'one', only, '合并'),
        { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
    }
    assert.deepEqual(route(card, 'one', '合并', 'Merge org/one#8'),
      { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7, 8] });
    const batch = set([{ question: '合并 org/one#7 和 org/one#8？' }, second]);
    assert.deepEqual(route(batch, 'one', '仅合并 PR #7 和 PR #8', '合并'),
      { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7, 8] });
    assert.equal(route(batch, 'one', '仅合并 PR #7 和 PR #8', 'Merge only PR #8'), null);
  });

  it('normalizes punctuation and recommendation suffixes without changing the submitted text', () => {
    const card = set([{ question: '是否合并 org/one#174 和 org/one#175？', options: ['合并'] }]);
    for (const reply of ['合并 PR #174 和 PR #175 (Recommended)', ' ；合并 PR #174 和 PR #175！(recommended)， ']) {
      const raw = answers(card, reply);
      assert.deepEqual(route(card, 'one', reply), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [174, 175] });
      assert.equal(approvalRepository(card, [174, 175], raw), 'org/one');
      assert.equal(raw[0].answer, reply);
    }
  });

  it('retains the repository from the card when the binding or task link changes', () => {
    const url = 'https://github.com/Org/One/pull/7';
    for (const q of [
      { question: '合并 ' + url + '？' },
      { question: '合并 PR #7？', context: url },
      { question: '合并 org/one#7？' },
    ]) {
      const card = set([q], 'TASK-1');
      assert.deepEqual(route(card, 'one'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
      assert.equal(route(card, 'two'), null);
      assert.equal(route(card), null);
      assert.equal(route(card, 'one', '合并 org/two#7'), null);
      assert.equal(route(card, 'one', '合并 https://other.example/org/two/pull/7'), null);
    }
    const linked = { ...set([{ question: '是否合并？' }], 'TASK-1'), prUrls: [url] };
    assert.deepEqual(route(linked, 'one'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
    assert.equal(route(linked, 'two'), null);
  });

  it('binds each approval to its own selected text, question, context and matching frozen links only', () => {
    const url = 'https://github.com/org/one/pull/7';
    const bare = '合并 PR #7';
    const qualified = '合并 org/one#7';
    const q = { question: '合并 PR #7？', options: [bare, qualified] };
    const card = set([q]);
    assert.equal(route(card, 'two', bare), null);
    assert.equal(route(card, 'one', bare), null);
    assert.equal(approvalRepository(card, [7], answers(card, bare)), null);
    assert.equal(route(set([{ ...q, header: url, detailedContext: url }]), 'one', bare), null);
    assert.equal(route(set([q, { question: '合并 org/one#7？' }]), 'one', bare, '合并'), null);
    assert.equal(route(set([{ ...q, multiSelect: true }]), 'one', [bare, qualified]), null);
    const allowed = { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] };
    assert.deepEqual(route(card, 'one', qualified), allowed);
    assert.deepEqual(route(set([{ ...q, options: [bare] }]), 'one', qualified), allowed);
    assert.deepEqual(route({ ...card, prUrls: [url] }, 'one', bare), allowed);
    assert.equal(route({ ...card, prUrls: ['https://github.com/org/two/pull/7'] }, 'one', qualified), null);
    assert.deepEqual(route(set([{ ...q, context: url, options: [bare, '合并 org/two#7'] }]), 'one', bare), allowed);
  });

  it('vetoes the entire card even when a hold names another PR', () => {
    const first = { question: '合并 org/one#7？', options: ['合并'] };
    const hold = '暂缓合并 org/one#7';
    const second = { question: '还有其他要求？', options: ['继续', hold] };
    const card = set([first, second]);
    for (const reply of [
      '暂缓合并所有 PR，等 PR #8 审完', 'Hold all PR merges until PR #8 is reviewed',
      hold, '暂缓合并 #7', '挂起 PR 7', '拒绝 https://github.com/org/one/pull/7', '先暂缓合并',
      '不同意 org/one#7', '反对 PR #7', 'Not #7', 'No to #7', '暂缓合并',
      '不要合并', '别合并', '先不合并', '取消合并', 'do not merge', "don't merge", 'hold merge',
      'cancel merge', 'skip merge', 'hold #8 and #7',
      ...['暂缓', '先不', '不要', '别', '取消', '拒绝', '跳过', '暂不', '等', '推迟', '稍后',
        'defer', 'hold', 'wait', 'skip', 'cancel', 'reject', 'pause', 'stop', 'do not', "don't",
        'not yet', 'later'].map(word => word + ' PR #8'),
    ]) {
      assert.equal(route(card, 'one', '合并', reply), null, reply);
      assert.equal(approvalRepository(card, [7], answers(card, '合并', reply)), null, reply);
    }
    assert.equal(route(set([second, first]), 'one', hold, '合并'), null);
    assert.equal(route(set([first, { ...second, options: ['继续'] }]), 'one', '合并', hold), null);
    assert.equal(route(set([first, { ...second, multiSelect: true }]), 'one', '合并', ['继续', hold]), null);
    assert.equal(route(set([first, { ...second, context: 'PR #7' }]), 'one', '合并', '暂缓'), null);
    assert.equal(route(set([first, { ...second, context: 'PR #7' }]), 'one', '合并', '否'), null);
    assert.equal(route(set([first, { ...second, question: 'PR #7 怎么处理？' }]), 'one', '合并', '取消'), null);
    const other = '暂缓合并 org/one#8';
    assert.equal(route(card, 'one', '合并', other), null);
    assert.equal(route(set([first, first]), 'one', '合并', '暂缓合并 #8'), null);
    assert.equal(route(set([first, { ...second, context: 'PR #8' }]), 'one', '合并', '暂缓'), null);
    assert.equal(route(set([second, first]), 'one', other, '合并'), null);
    const multi = set([first, { ...second, multiSelect: true, options: ['继续', other] }]);
    assert.equal(route(multi, 'one', '合并', ['继续', other]), null);
    assert.equal(approvalRepository(multi, [7], answers(multi, '合并', ['继续', other])), null);
  });

  it('never narrows a veto to a PR in a question or its context', () => {
    const first = { question: '合并 org/one#7？', options: ['合并'] };
    const card = set([first, { question: '还有其他要求？', context: '另有 PR #8 待审查', options: ['继续'] }]);
    for (const reply of ['暂缓合并所有 PR', '挂起全部', '取消所有', 'hold all', '暂缓合并', '不要合并',
      '先不合并', '取消合并', 'do not merge', 'hold merge']) {
      assert.equal(route(card, 'one', '合并', reply), null, reply);
      assert.equal(approvalRepository(card, [7], answers(card, '合并', reply)), null, reply);
    }
    const scoped = set([first, { question: '是否合并 org/one#8？', options: ['暂缓', '跳过'] }]);
    for (const reply of ['暂缓', '跳过']) {
      assert.equal(route(scoped, 'one', '合并', reply), null);
      assert.equal(approvalRepository(scoped, [7], answers(scoped, '合并', reply)), null);
    }
  });

  it('rejects conflicting PR mentions before falling back to a single frozen link', () => {
    const linked = (context: string) => ({
      ...set([{ question: '是否合并？', context, options: ['合并'] }]),
      prUrls: ['https://github.com/org/one/pull/7'],
    });
    for (const ref of ['PR 8', 'PR #8', '#8', 'pull request 8', '/pull/8', 'org/one#8']) {
      const card = linked(ref + ' 已通过评审');
      assert.equal(route(card, 'one'), null, ref);
      assert.equal(approvalRepository(card, [7], answers(card)), null, ref);
    }
    assert.deepEqual(route(linked('PR 7 已通过评审'), 'one'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
  });

  it('requires unambiguous evidence for each approved number, even after rebinding', () => {
    for (const context of [
      '', 'https://example.com/org/two/pull/7', 'https://github.com/org/two/pull/8',
      'https://github.com/org/one/pull/7 https://github.com/org/two/pull/7',
    ]) {
      const card = set([{ question: '合并 PR #7？', context }], 'TASK-1');
      assert.equal(route(card, 'two'), null, context);
    }
    assert.equal(route(set([{ question: '合并 org/one#7 和 org/two#8？' }]), 'one'), null);
    const foreign = set([{ question: '合并 https://other.example/org/one/pull/7？' }]);
    foreign.prUrls = ['https://github.com/org/two/pull/7'];
    assert.equal(route(foreign, 'two'), null);
    const batch = set([{ question: '合并 PR #7 和 #8？', context: 'https://github.com/org/one/pull/7' }]);
    assert.equal(route(batch, 'one'), null);
    batch.questions[0].context += ' https://github.com/org/two/pull/8';
    assert.equal(route(batch, 'one'), null);
    assert.deepEqual(route(batch, 'one', '仅合并 PR #7'), { kind: 'pr', expectedRepo: 'org/one', prNumbers: [7] });
  });
});
