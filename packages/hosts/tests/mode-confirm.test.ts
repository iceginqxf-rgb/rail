import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAutoRetryLimit } from '../../core/server/workers/runner.js';
import { ModeBreakdown } from '../../ui/components/ModeBreakdown.js';
import { ModeConfirmDialog } from '../../ui/components/ModeConfirmDialog.js';
import {
  I18nProvider,
  SUPPORTED_LOCALES,
  translate,
  type MessageKey,
  type SupportedLocale,
} from '../../ui/i18n/index.js';
import { MODES, resolvePendingMode } from '../../ui/utils/delegation-mode.js';

describe('resolvePendingMode', () => {
  it('has nothing to confirm without a request or for the current mode', () => {
    for (const { mode } of MODES) {
      assert.equal(resolvePendingMode(mode, null), null);
      assert.equal(resolvePendingMode(mode, mode), null);
    }
  });

  it('returns the requested mode when it differs from the current one', () => {
    for (const current of MODES) {
      for (const requested of MODES.filter((m) => m !== current)) {
        assert.equal(resolvePendingMode(current.mode, requested.mode), requested.mode);
      }
    }
  });
});

describe('MODES', () => {
  it('shows the same auto-retry limits the runner enforces', () => {
    assert.deepEqual(
      MODES.map((m) => [m.mode, m.autoRetries]),
      MODES.map((m) => [m.mode, getAutoRetryLimit(m.mode)])
    );
    assert.deepEqual(MODES.map((m) => m.autoRetries), [0, 1, 2]);
  });
});

const render = (locale: SupportedLocale, child: ReactElement) =>
  renderToStaticMarkup(createElement(I18nProvider, { rawLocale: locale, children: child }));

// Translated string as React escapes it in markup.
const escaped = (locale: SupportedLocale, key: MessageKey, vars?: Record<string, string | number>) =>
  renderToStaticMarkup(createElement('i', null, translate(locale, key, vars))).slice(3, -4);

/** The visible text of the summary and of each stage row as `name | role | note`. */
function readBreakdown(html: string) {
  return {
    summary: html.match(/<div class="ws-mode-summary">([^<]*)<\/div>/)?.[1],
    rows: [...html.matchAll(/<li class="ws-mode-stage">(.*?)<\/li>/g)].map((row) =>
      row[1]
        .split(/<[^>]+>/)
        .filter(Boolean)
        .join(' | ')
    ),
  };
}

describe('ModeBreakdown', () => {
  const ZH_CN: Record<string, { summary: string; rows: string[] }> = {
    default: {
      summary: '预计节省 ~50–60% 协调者 Token（Worker 调用最少）',
      rows: [
        '调研 | 协调者 | 直接阅读源码与排查上下文',
        '计划 | 协调者 | 编写完整详细的实施计划',
        '执行 | 实现 | 独立编码与提 PR，不自动重试',
        '审查 | 协调者 | 亲自核对 Handoff 与代码改动',
      ],
    },
    balanced: {
      summary: '预计节省 ~65–75% 协调者 Token（Worker 调用适中）',
      rows: [
        '调研 | 协调者 | 调研 | 简单定位由协调者查看，跨模块排查交给调研 Worker',
        '计划 | 协调者 | 只写目标、约束与验收标准',
        '执行 | 实现 | 独立编码与提 PR，机械失败自动重试 1 次',
        '审查 | 协调者 | 审查 | 小改动由协调者核对，大改动/多文件走独立审查 Worker',
      ],
    },
    extreme: {
      summary: '预计节省 ~80–90% 协调者 Token（Worker 调用最多）',
      rows: [
        '调研 | 调研 | 源码阅读与排查全部外包给调研 Worker',
        '计划 | 协调者 | 仅写 5–8 行极简验收契约',
        '执行 | 实现 | 独立编码与提 PR，机械失败自动重试 2 次',
        '审查 | 审查 | 所有 PR 走独立审查 Worker，协调者只看通过/打回结论',
      ],
    },
  };

  it('shows the agreed Simplified Chinese copy and roles for every mode', () => {
    for (const { mode } of MODES) {
      const html = render('zh-CN', createElement(ModeBreakdown, { mode }));
      assert.deepEqual(readBreakdown(html), ZH_CN[mode]);
    }
  });

  it('keeps the same four stages, role names, savings and retry counts in every locale', () => {
    const savings = { default: '50', balanced: '65', extreme: '80' };
    for (const locale of SUPPORTED_LOCALES) {
      for (const { mode } of MODES) {
        const html = render(locale, createElement(ModeBreakdown, { mode }));
        const { summary, rows } = readBreakdown(html);
        const cells = rows.map((row) => row.split(' | '));

        assert.ok(summary?.includes(savings[mode]));
        assert.deepEqual(
          cells.map(([name]) => name),
          (['research', 'plan', 'execute', 'review'] as const).map((stage) =>
            escaped(locale, `settings.mode.stage.${stage}`)
          )
        );
        const research = escaped(locale, 'settings.roles.research');
        const review = escaped(locale, 'settings.roles.review');
        const implementation = escaped(locale, 'settings.roles.implementation');
        const orchestrator = escaped(locale, 'settings.roles.orchestrator');
        const expected = {
          default: [[orchestrator], [orchestrator], [implementation], [orchestrator]],
          balanced: [[orchestrator, research], [orchestrator], [implementation], [orchestrator, review]],
          extreme: [[research], [orchestrator], [implementation], [review]],
        }[mode];
        assert.deepEqual(cells.map((row) => row.slice(1, -1)), expected);
        const colors = new Map([
          [orchestrator, 'orchestrator'],
          [research, 'research'],
          [implementation, 'implementation'],
          [review, 'review'],
        ]);
        assert.deepEqual(
          [...html.matchAll(/class="ws-role-chip ws-role-(\w+)"/g)].map((match) => match[1]),
          expected.flat().map((label) => colors.get(label))
        );
        const retries = getAutoRetryLimit(mode);
        if (retries > 0) assert.ok(cells[2][2].includes(String(retries)), `${locale} ${mode}`);
        assert.ok(!html.includes('{{'));
      }
    }
  });
});

describe('ModeConfirmDialog', () => {
  const noop = () => {};

  it('renders an accessible dialog with the shared breakdown and two actions in every locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const info of MODES) {
        const html = render(
          locale,
          createElement(ModeConfirmDialog, { mode: info.mode, onConfirm: noop, onCancel: noop })
        );
        const breakdown = render(
          locale,
          createElement(ModeBreakdown, { mode: info.mode, id: 'ws-mode-confirm-points' })
        );

        assert.match(html, /^<dialog [^>]*role="dialog"/);
        assert.match(html, /^<dialog [^>]*aria-modal="true"/);
        assert.match(html, /^<dialog [^>]*aria-labelledby="ws-mode-confirm-title"/);
        assert.match(html, /^<dialog [^>]*aria-describedby="ws-mode-confirm-points"/);
        assert.ok(
          html.includes(
            `id="ws-mode-confirm-title">${escaped(locale, 'settings.mode.confirm.title', { mode: translate(locale, info.labelKey) })}</h2>`
          )
        );
        assert.ok(html.includes(breakdown));
        assert.equal(html.match(/<button /g)?.length, 2);
        assert.ok(
          html.indexOf(`>${escaped(locale, 'settings.mode.confirm.cancel')}</button>`) <
            html.indexOf(`>${escaped(locale, 'settings.mode.confirm.ok')}</button>`)
        );
        assert.ok(!html.includes('{{'));
      }
    }
  });
});
