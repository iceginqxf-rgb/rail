import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveLocale,
  resolveEffectiveLocale,
  translate,
  formatTimeShort,
  SUPPORTED_LOCALES,
  DICTIONARIES,
  LOCALE_NATIVE_LABELS,
  type MessageKey,
  type SupportedLocale,
} from '../../ui/i18n/index';
import { en } from '../../ui/i18n/locales/en';

const ALL_LOCALES: SupportedLocale[] = [
  'en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru',
];

describe('resolveLocale', () => {
  it('resolves all 10 supported locales', () => {
    for (const loc of ALL_LOCALES) {
      assert.equal(resolveLocale(loc), loc);
    }
  });

  it('maps zh-hant variants to zh-TW', () => {
    assert.equal(resolveLocale('zh-hant'), 'zh-TW');
    assert.equal(resolveLocale('zh-Hant-HK'), 'zh-TW');
    assert.equal(resolveLocale('zh-HK'), 'zh-TW');
    assert.equal(resolveLocale('zh-MO'), 'zh-TW');
    assert.equal(resolveLocale('zh-TW'), 'zh-TW');
    assert.equal(resolveLocale('zh-tw'), 'zh-TW');
  });

  it('maps other zh variants to zh-CN', () => {
    assert.equal(resolveLocale('zh'), 'zh-CN');
    assert.equal(resolveLocale('zh-Hans-CN'), 'zh-CN');
    assert.equal(resolveLocale('zh-SG'), 'zh-CN');
    assert.equal(resolveLocale('zh-CN'), 'zh-CN');
  });

  it('maps all pt variants to pt-BR', () => {
    assert.equal(resolveLocale('pt'), 'pt-BR');
    assert.equal(resolveLocale('pt-PT'), 'pt-BR');
    assert.equal(resolveLocale('pt-BR'), 'pt-BR');
  });

  it('maps primary language prefixes', () => {
    assert.equal(resolveLocale('ja-JP'), 'ja');
    assert.equal(resolveLocale('ko-KR'), 'ko');
    assert.equal(resolveLocale('de-CH'), 'de');
    assert.equal(resolveLocale('fr-CA'), 'fr');
    assert.equal(resolveLocale('es-419'), 'es');
    assert.equal(resolveLocale('ru-RU'), 'ru');
  });

  it('falls back to en for unknown or empty values', () => {
    assert.equal(resolveLocale(''), 'en');
    assert.equal(resolveLocale(null), 'en');
    assert.equal(resolveLocale(undefined), 'en');
    assert.equal(resolveLocale('xx'), 'en');
    assert.equal(resolveLocale('it-IT'), 'en');
    assert.equal(resolveLocale('ar-SA'), 'en');
  });
});

describe('dictionaries', () => {
  it('all 10 dictionaries have identical key sets to en', () => {
    const enKeys = Object.keys(en).sort();
    for (const loc of ALL_LOCALES) {
      const dict = DICTIONARIES[loc];
      const dictKeys = Object.keys(dict).sort();
      assert.deepEqual(dictKeys, enKeys, `Key mismatch in ${loc}`);
    }
  });

  it('单仓选择器在所有语言中都显示阻塞数量和隐藏任务源', () => {
    for (const locale of ALL_LOCALES) {
      const text = translate(locale, 'picker.locked', { busy: 17, review: 29 });
      assert.ok(text.includes('17') && text.includes('29'));
      assert.ok(translate(locale, 'picker.hidden', { source: 'github_project' }).includes('github_project'));
    }
  });

  it('切仓通知在每种语言中均包含新旧项目路径和人工转达提示', () => {
    for (const locale of ALL_LOCALES) {
      const message = translate(locale, 'picker.switched', { from: '/旧 项目', to: '/新 项目' });
      assert.ok(message.includes('/旧 项目') && message.includes('/新 项目'));
      for (const key of ['picker.relay', 'picker.copy', 'picker.copied'] as const) {
        assert.ok(DICTIONARIES[locale][key].trim());
      }
    }
  });

  it('includes all status and sync messages', () => {
    for (const locale of ALL_LOCALES) {
      for (const key of ['backlog', 'staging', 'pending', 'unset', 'unavailable'] as const) {
        assert.ok(DICTIONARIES[locale][`tasks.status.${key}`].trim());
      }
    }
    assert.equal(DICTIONARIES['zh-CN']['tasks.status.backlog'], '待规划');
    assert.equal(DICTIONARIES['zh-CN']['tasks.status.staging'], '待验收');
  });

  it('no dictionary has empty strings', () => {
    for (const loc of ALL_LOCALES) {
      const dict = DICTIONARIES[loc];
      for (const [key, val] of Object.entries(dict)) {
        assert.ok(val.length > 0, `${loc}.${key} is empty`);
      }
    }
  });

  it('all {{placeholders}} in en are preserved in every translation', () => {
    const placeholderRe = /\{\{(\w+)\}\}/g;
    for (const [key, enVal] of Object.entries(en)) {
      const enPlaceholders = new Set(
        [...enVal.matchAll(placeholderRe)].map((m) => m[1])
      );
      if (enPlaceholders.size === 0) continue;
      for (const loc of ALL_LOCALES) {
        const val = DICTIONARIES[loc][key as MessageKey];
        const valPlaceholders = new Set(
          [...val.matchAll(placeholderRe)].map((m) => m[1])
        );
        for (const ph of enPlaceholders) {
          assert.ok(
            valPlaceholders.has(ph),
            `${loc}.${key} missing placeholder {{${ph}}}`
          );
        }
      }
    }
  });
});

describe('orchestration mode copy', () => {
  const modeKeys = (Object.keys(DICTIONARIES.en) as MessageKey[]).filter((key) =>
    key.startsWith('settings.mode.')
  );

  it('has no leftover keys from the old bullet layout', () => {
    assert.deepEqual(
      modeKeys.filter((key) => /\.(desc\d|workerCost)$/.test(key)),
      []
    );
  });

  it('uses the localized orchestrator name and retains Worker terminology', () => {
    const names: Record<SupportedLocale, string> = {
      en: 'Orchestrator',
      'zh-CN': '协调者',
      'zh-TW': '協調者',
      ja: 'オーケストレーター',
      ko: '오케스트레이터',
      de: 'Koordinator',
      fr: 'Orchestrateur',
      es: 'Orquestador',
      'pt-BR': 'Orquestrador',
      ru: 'Оркестратор',
    };
    for (const locale of SUPPORTED_LOCALES) {
      const dict = DICTIONARIES[locale];
      assert.equal(dict['settings.roles.orchestrator'], names[locale]);
      assert.equal(dict['inbox.orchestrator'], names[locale]);
      for (const key of modeKeys) {
        // Allow capitalization and grammatical endings in running text.
        assert.equal(
          dict[key].toLowerCase().includes(names[locale].toLowerCase()),
          DICTIONARIES.en[key].includes('Orchestrator'),
          `${locale} ${key}`
        );
        assert.equal(dict[key].includes('Worker'), DICTIONARIES.en[key].includes('Worker'));
        if (locale !== 'en') assert.doesNotMatch(dict[key], /Orchestrator/i);
      }
    }
  });
});

describe('translate', () => {
  it('returns English for en locale', () => {
    assert.equal(translate('en', 'tab.tasks'), 'Tasks');
    assert.equal(translate('en', 'tab.settings'), 'Settings');
  });

  it('returns translated string for other locales', () => {
    assert.equal(translate('zh-CN', 'tab.tasks'), '任务');
    assert.equal(translate('zh-TW', 'tab.tasks'), '任務');
    assert.equal(translate('ja', 'tab.tasks'), 'タスク');
    assert.equal(translate('ko', 'tab.tasks'), '태스크');
  });

  it('interpolates variables', () => {
    assert.equal(
      translate('en', 'app.decisionsSent', { count: 3 }),
      'Sent 3 decisions'
    );
    assert.equal(
      translate('zh-CN', 'app.decisionsSent', { count: 3 }),
      '已发送 3 个决定'
    );
    assert.equal(
      translate('en', 'tasks.showMore', { count: 5 }),
      'Show 5 more'
    );
  });

  it('handles missing variables gracefully', () => {
    const result = translate('en', 'app.decisionsSent');
    assert.ok(result.includes('{{count}}') || result.includes('decisions'));
  });
});

describe('formatTimeShort', () => {
  it('formats valid ISO strings', () => {
    const result = formatTimeShort('2024-01-15T14:30:00Z', 'en-US');
    assert.ok(result.length > 0);
  });

  it('returns empty string for invalid input', () => {
    assert.equal(formatTimeShort('not-a-date', 'en-US'), '');
    assert.equal(formatTimeShort('', 'en-US'), '');
  });
});

describe('SUPPORTED_LOCALES', () => {
  it('contains exactly 10 locales', () => {
    assert.equal(SUPPORTED_LOCALES.length, 10);
  });
});

describe('resolveEffectiveLocale', () => {
  it("'auto' follows the host locale", () => {
    const res = resolveEffectiveLocale('auto', 'zh-Hans-CN');
    assert.equal(res.locale, 'zh-CN');
    assert.equal(res.rawLocale, 'zh-Hans-CN');
  });

  it('undefined/null follows the host locale', () => {
    for (const pref of [undefined, null] as const) {
      const res = resolveEffectiveLocale(pref, 'en-US');
      assert.equal(res.locale, 'en');
      assert.equal(res.rawLocale, 'en-US');
    }
  });

  it("explicit 'en' overrides a zh-CN host", () => {
    const res = resolveEffectiveLocale('en', 'zh-CN');
    assert.equal(res.locale, 'en');
    assert.equal(res.rawLocale, 'en');
  });

  it("explicit 'zh-CN' overrides an en-US host", () => {
    const res = resolveEffectiveLocale('zh-CN', 'en-US');
    assert.equal(res.locale, 'zh-CN');
    assert.equal(res.rawLocale, 'zh-CN');
  });

  it('empty host locale falls back to en', () => {
    for (const host of ['', '   ', null as unknown as string, undefined as unknown as string]) {
      const res = resolveEffectiveLocale('auto', host);
      assert.equal(res.locale, 'en');
      assert.equal(res.rawLocale, 'en');
    }
  });
});

describe('LOCALE_NATIVE_LABELS', () => {
  it('covers every supported locale with a non-empty string', () => {
    for (const loc of SUPPORTED_LOCALES) {
      const label = LOCALE_NATIVE_LABELS[loc];
      assert.equal(typeof label, 'string');
      assert.ok(label.length > 0, `LOCALE_NATIVE_LABELS[${loc}] is empty`);
    }
  });
});
