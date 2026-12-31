import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider, SUPPORTED_LOCALES, translate, type SupportedLocale } from '../../ui/i18n/index.js';
import type { MergeMethodUi } from '../../ui/types.js';

// Icons.tsx imports SVG assets normally handled by Vite.
registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg') ? { format: 'module', source: 'export default ""', shortCircuit: true } : next(url, context),
});
const { MergeMethodOptions, MergeSplitButton } = await import('../../ui/components/PrsTab.js');

function render(rawLocale: SupportedLocale, method?: MergeMethodUi, busy = false) {
  const children = createElement(MergeSplitButton, {
    state: method && { method, busy },
    onSelect: () => {},
    onMerge: () => {},
  });
  return renderToStaticMarkup(createElement(I18nProvider, { rawLocale, children }));
}

describe('PR merge split button', () => {
  it('defaults to Squash with one action and a collapsed method picker', () => {
    const html = render('zh-CN');
    assert.equal(html.match(/<button /g)?.length, 2);
    assert.match(html, /title="Squash">合并<\/button>/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /disabled|ws-select-menu/);
  });

  it('exposes the selected method on both halves in every locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const method of ['squash', 'merge', 'rebase'] as const) {
        const html = render(locale, method);
        const label = translate(locale, `prs.method.${method}`);
        const picker = translate(locale, 'prs.chooseMethod', { method: label });
        assert.ok(html.includes(`title="${label}">${translate(locale, 'prs.merge')}</button>`));
        assert.ok(picker.includes(label) && html.includes(`aria-label="${picker}"`));
      }
    }
  });

  it('marks only the current method in the ordered list of options', () => {
    const methods = ['squash', 'merge', 'rebase'] as const;
    for (const method of methods) {
      const html = renderToStaticMarkup(createElement(MergeMethodOptions, { method, onSelect: () => {} }));
      const options = html.match(/<button .*?<\/button>/g) ?? [];
      assert.equal(options.length, methods.length);
      methods.forEach((value, index) => {
        const option = options[index];
        assert.ok(option.includes(`>${translate('en', `prs.method.${value}`)}<`));
        assert.ok(option.includes(`aria-pressed="${method === value}"`));
        assert.equal(option.includes('ws-select-check'), method === value);
      });
    }
  });

  it('disables both halves while merging and keeps the selected method', () => {
    const html = render('en', 'rebase', true);
    assert.equal(html.match(/<button [^>]*disabled/g)?.length, 2);
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /title="Rebase"/);
    assert.match(html, /ws-spin/);
    assert.ok(html.includes(translate('en', 'prs.merging')));
  });
});
