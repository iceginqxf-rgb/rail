import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLI_ADAPTERS,
  detectAllClis,
  installStates,
  invalidateCliCache,
  mapClaudeEffort,
  parseAntigravityModels,
  parseCliVersionOutput,
  parseCodexConfigToml,
  parseCodexModelsCacheJson,
  parseDroidExecHelpModels,
  pickBestAvailableProfile,
  profileForProvider,
  startCliInstall,
  WORKER_ADAPTERS,
} from '../../core/server/workers/adapters.js';
import type { DetectedCliInfo, WorkerProfileSelection } from '../../core/server/types.js';
import type { WorkerStartParams } from '../../core/server/workers/types.js';

function makeStartParams(overrides?: Partial<WorkerStartParams>): WorkerStartParams {
  return {
    workerId: 'wrk_test0001',
    taskId: 'TASK-1',
    prompt: 'do the thing',
    model: 'test-model',
    reasoningEffort: 'high',
    worktreePath: '/tmp/worktree',
    sharedDir: '/tmp/shared',
    handoffSchemaPath: '/tmp/schema.json',
    lastMessagePath: '/tmp/last.txt',
    handoffOutputPath: '/tmp/handoff.json',
    ...overrides,
  };
}

function makeCli(overrides: Partial<DetectedCliInfo>): DetectedCliInfo {
  return {
    provider: 'droid',
    label: 'Test CLI',
    binary: 'test',
    available: true,
    path: '/usr/bin/test',
    suggestedModels: ['model-a'],
    supportsResume: true,
    supportsOutputSchema: false,
    ...overrides,
  };
}

describe('detectAllClis', () => {
  it('returns all 5 providers with canonical install metadata', () => {
    const clis = detectAllClis();
    const providers = clis.map((c) => c.provider).sort();
    assert.deepEqual(providers, ['antigravity', 'claude', 'codex', 'droid', 'pi']);

    const byProvider = new Map(clis.map((c) => [c.provider, c]));

    assert.equal(byProvider.get('codex')?.installCommand, 'npm install -g @openai/codex');
    assert.equal(byProvider.get('codex')?.docsUrl, 'https://github.com/openai/codex');

    assert.equal(byProvider.get('droid')?.installCommand, 'curl -fsSL https://app.factory.ai/cli | sh');
    assert.equal(byProvider.get('droid')?.docsUrl, 'https://docs.factory.ai/cli/getting-started/overview');

    assert.equal(byProvider.get('pi')?.installCommand, 'npm install -g @mariozechner/pi-coding-agent');
    assert.equal(byProvider.get('pi')?.docsUrl, 'https://github.com/badlogic/pi-mono');

    assert.equal(byProvider.get('claude')?.installCommand, 'npm install -g @anthropic-ai/claude-code');
    assert.equal(byProvider.get('claude')?.docsUrl, 'https://docs.anthropic.com/en/docs/claude-code');

    assert.equal(byProvider.get('antigravity')?.installCommand, null);
    assert.equal(byProvider.get('antigravity')?.docsUrl, null);
    assert.equal(byProvider.get('antigravity')?.available, true);
  });

  it('returns cached scan results across repeated calls', () => {
    const first = detectAllClis();
    const second = detectAllClis();
    assert.equal(first.length, second.length);
    // Cached scan metadata is stable: same providers, same availability,
    // same resolved paths — no rescan of the filesystem or --version calls.
    for (let i = 0; i < first.length; i++) {
      assert.equal(first[i].provider, second[i].provider);
      assert.equal(first[i].available, second[i].available);
      assert.equal(first[i].path, second[i].path);
      assert.equal(first[i].version, second[i].version);
    }
  });

  it('invalidateCliCache() forces a fresh scan', () => {
    const before = detectAllClis();
    invalidateCliCache();
    const after = detectAllClis();
    assert.equal(after.length, before.length);
    // Fresh objects from a new scan (not the same array instance).
    assert.notEqual(after, before);
  });

  it('detectAllClis({ refreshCache: true }) forces a fresh scan', () => {
    const before = detectAllClis();
    const after = detectAllClis({ refreshCache: true });
    assert.equal(after.length, before.length);
    assert.notEqual(after, before);
  });

  it('overlays live install state onto cached scan results', () => {
    try {
      // Prime the cache, then mark droid as installing.
      detectAllClis();
      installStates.set('droid', { state: 'installing', message: null });
      const cached = detectAllClis();
      const droid = cached.find((c) => c.provider === 'droid');
      assert.equal(droid?.installState, 'installing');
      // A second cached call still reflects the live install state.
      const again = detectAllClis();
      assert.equal(again.find((c) => c.provider === 'droid')?.installState, 'installing');
    } finally {
      installStates.delete('droid');
      invalidateCliCache();
    }
  });
});

describe('parseCliVersionOutput', () => {
  it('parses plain semver', () => {
    assert.equal(parseCliVersionOutput('0.42.0'), '0.42.0');
  });

  it('parses name-prefixed version', () => {
    assert.equal(parseCliVersionOutput('codex 0.1.2'), '0.1.2');
  });

  it('parses v-prefixed prerelease', () => {
    assert.equal(parseCliVersionOutput('v2.3.4-beta.1'), '2.3.4-beta.1');
  });

  it('handles multiline --version output', () => {
    assert.equal(parseCliVersionOutput('droid 1.2.3\nsome other line'), '1.2.3');
  });

  it('returns null for empty/invalid strings', () => {
    assert.equal(parseCliVersionOutput(''), null);
    assert.equal(parseCliVersionOutput('no version here'), null);
    assert.equal(parseCliVersionOutput('version'), null);
  });
});

describe('pickBestAvailableProfile', () => {
  const base: WorkerProfileSelection = {
    provider: 'pi',
    model: 'pi-model-x',
    reasoningEffort: 'high',
  };

  it('preserves current profile when its provider is available', () => {
    const clis = [
      makeCli({ provider: 'pi', available: true }),
      makeCli({ provider: 'droid', available: true }),
    ];
    const result = pickBestAvailableProfile(clis, base);
    assert.deepEqual(result, base);
  });

  it('falls back in priority order droid > codex > claude > pi > antigravity', () => {
    // pi missing -> droid wins
    let clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'droid', available: true, suggestedModels: ['droid-model'] }),
      makeCli({ provider: 'claude', available: true }),
    ];
    let result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'droid');
    assert.equal(result.model, 'droid-model');
    assert.equal(result.reasoningEffort, 'high');

    // droid missing -> codex next
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: true, suggestedModels: ['codex-model'] }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: true }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'codex');
    assert.equal(result.model, 'codex-model');

    // only claude available
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: false }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: true, suggestedModels: ['sonnet'] }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'claude');
    assert.equal(result.model, 'sonnet');

    // only antigravity (built-in) available
    clis = [
      makeCli({ provider: 'pi', available: false }),
      makeCli({ provider: 'codex', available: false }),
      makeCli({ provider: 'droid', available: false }),
      makeCli({ provider: 'claude', available: false }),
      makeCli({ provider: 'antigravity', available: true, suggestedModels: ['inherit', 'flash'] }),
    ];
    result = pickBestAvailableProfile(clis, base);
    assert.equal(result.provider, 'antigravity');
    assert.equal(result.model, 'inherit');
    assert.equal(result.reasoningEffort, 'high');
  });

  it('keeps the saved provider while it is there, the CLI of the other host included', () => {
    const builtin = makeCli({ provider: 'antigravity', available: true, suggestedModels: ['inherit'] });
    const claude = makeCli({ provider: 'claude', available: true });
    const pick = (clis: DetectedCliInfo[], provider: 'claude' | 'antigravity' | 'pi') =>
      pickBestAvailableProfile(clis, { ...base, provider }).provider;
    assert.equal(pick([claude, builtin], 'claude'), 'claude');
    assert.equal(pick([claude, builtin], 'antigravity'), 'antigravity');
    assert.equal(pick([claude, builtin], 'pi'), 'claude', 'Its own subagents come last');
  });

  it('prefers modelOptions[0] over suggestedModels[0]', () => {
    const clis = [
      makeCli({
        provider: 'droid',
        available: true,
        suggestedModels: ['fallback'],
        modelOptions: [{ id: 'opt-model', label: 'Opt Model' }],
      }),
    ];
    const result = pickBestAvailableProfile(clis, { provider: 'codex', model: 'x', reasoningEffort: 'low' });
    assert.equal(result.provider, 'droid');
    assert.equal(result.model, 'opt-model');
    assert.equal(result.reasoningEffort, 'low');
  });

  it('returns current unchanged when nothing is available', () => {
    const clis = [makeCli({ provider: 'codex', available: false })];
    const result = pickBestAvailableProfile(clis, base);
    assert.deepEqual(result, base);
  });
});

describe('profileForProvider', () => {
  const droid: WorkerProfileSelection = { provider: 'droid', model: 'droid-model', reasoningEffort: 'high' };
  const codex = makeCli({
    provider: 'codex',
    modelOptions: [
      { id: 'codex-a', label: 'A' },
      { id: 'codex-b', label: 'B', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'medium' },
    ],
  });

  it('never carries a saved model over to another CLI', () => {
    assert.deepEqual(profileForProvider([codex], 'codex', [droid]), {
      provider: 'codex', model: 'codex-a', reasoningEffort: 'high',
    });
  });

  it('uses the first saved selection for the named CLI, even when that CLI is missing', () => {
    const saved: WorkerProfileSelection = { provider: 'codex', model: 'saved', reasoningEffort: 'low' };
    const missing = makeCli({ provider: 'codex', available: false });
    assert.deepEqual(profileForProvider([missing], 'codex', [droid, saved]), saved);
    assert.deepEqual(profileForProvider([codex], 'codex', [{ ...saved, model: 'role' }, saved]), { ...saved, model: 'role' });
  });

  it('keeps a requested model and replaces an effort it does not support', () => {
    assert.deepEqual(profileForProvider([codex], 'codex', [droid], 'codex-b'), {
      provider: 'codex', model: 'codex-b', reasoningEffort: 'medium',
    });
    assert.equal(profileForProvider([codex], 'codex', [droid], 'unlisted').model, 'unlisted');
  });
});

describe('startCliInstall', () => {
  it('rejects antigravity cleanly without spawning', () => {
    const res = startCliInstall('antigravity');
    assert.equal(res.started, false);
    assert.ok(res.error && res.error.length > 0);
    assert.equal(res.cli.provider, 'antigravity');
    assert.equal(res.cli.installCommand, null);
  });

  it('rejects unknown provider cleanly', () => {
    // Type-cast to simulate an unsupported provider reaching the boundary.
    const res = startCliInstall('unknown-provider' as never);
    assert.equal(res.started, false);
    assert.ok(res.error);
  });
});

describe('auth status detection', () => {
  it('exposes authStatus/authDetail/loginCommand on every CLI entry', () => {
    invalidateCliCache();
    const clis = detectAllClis({ refreshCache: true });
    for (const cli of clis) {
      assert.ok(
        cli.authStatus === 'authenticated' ||
          cli.authStatus === 'unauthenticated' ||
          cli.authStatus === 'unknown',
        `${cli.provider} has a valid authStatus`
      );
      if (cli.provider === 'antigravity') {
        assert.equal(cli.authStatus, 'unknown');
        assert.equal(cli.loginCommand, null);
      } else {
        assert.ok(cli.loginCommand, `${cli.provider} carries a login command hint`);
      }
    }
  });

  it('never embeds credential material in authDetail', () => {
    invalidateCliCache();
    const clis = detectAllClis({ refreshCache: true });
    for (const cli of clis) {
      const detail = cli.authDetail || '';
      assert.ok(!/(sk-|fk-|key=|token=)/i.test(detail), `${cli.provider} detail leaks no secrets`);
    }
  });
});

describe('droid exec --help parsing', () => {
  const SAMPLE_HELP = `
Usage: droid exec [options] [prompt]

Available Models:
  auto                                                                  Auto Model
  claude-opus-5-5                                                       Opus 5.5 (default)
  claude-opus-5                                                         Opus 5
  gpt-5.5                                                               GPT-5.5
  minimax-m3                                                            MiniMax M3
  glm-5.3-flash                                                         GLM-5.3-Flash

Custom Models:
  custom:magpie/devin/swe-2                                             SWE-2 · Devin

Model details:
  - Auto Model: supports reasoning: No; supported: [none]; default: none
  - Opus 5.5: supports reasoning: Yes; supported: [low, medium, high, xhigh, max]; default: medium
  - Opus 5: supports reasoning: Yes; supported: [off, low, medium, high, xhigh, max]; default: high
  - GPT-5.5: supports reasoning: Yes; supported: [low, medium, high, xhigh]; default: medium
  - MiniMax M3: supports reasoning: Yes; supported: [high]; default: high
  - GLM-5.3-Flash: supports reasoning: Yes; supported: [low, high, max]; default: high
`;

  it('extracts built-in models with per-model reasoning effort ladders', () => {
    const entries = parseDroidExecHelpModels(SAMPLE_HELP);
    assert.equal(entries.length, 6);
    const opus = entries.find((e) => e.id === 'claude-opus-5-5');
    assert.ok(opus);
    assert.deepEqual(opus.efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(opus.defaultEffort, 'medium');
    const auto = entries.find((e) => e.id === 'auto');
    assert.deepEqual(auto?.efforts, ['none']);
    assert.equal(auto?.defaultEffort, 'none');
  });

  it('handles the (default) suffix on the current default model row', () => {
    const entries = parseDroidExecHelpModels(SAMPLE_HELP);
    const opus = entries.find((e) => e.id === 'claude-opus-5-5');
    assert.equal(opus?.label, 'Opus 5.5 (default)');
    assert.ok(opus?.efforts && opus.efforts.length > 0);
  });

  it('excludes custom: rows from the built-in parse', () => {
    const entries = parseDroidExecHelpModels(SAMPLE_HELP);
    assert.equal(entries.filter((e) => e.id.startsWith('custom:')).length, 0);
  });

  it('returns empty array for empty or malformed input', () => {
    assert.deepEqual(parseDroidExecHelpModels(''), []);
    assert.deepEqual(parseDroidExecHelpModels('no models here'), []);
  });
});

describe('codex models_cache.json parsing', () => {
  const SAMPLE_CACHE = JSON.stringify({
    fetched_at: '2026-12-27T00:00:00Z',
    models: [
      {
        slug: 'gpt-6.3-astra',
        display_name: 'GPT-6.3-Astra',
        default_reasoning_level: 'medium',
        supported_reasoning_levels: [
          { effort: 'low', description: 'fast' },
          { effort: 'medium', description: 'balanced' },
          { effort: 'high', description: 'deep' },
          { effort: 'xhigh', description: 'deeper' },
          { effort: 'max', description: 'max' },
          { effort: 'ultra', description: 'ultra' },
          { effort: 'persistent', description: 'persistent' },
        ],
        visibility: 'list',
      },
      {
        slug: 'hidden-model',
        display_name: 'Hidden',
        visibility: 'hidden',
        supported_reasoning_levels: [{ effort: 'low' }],
      },
      {
        slug: 'gpt-5.3-codex',
        display_name: 'GPT-5.3-Codex',
        visibility: 'list',
        default_reasoning_level: 'high',
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }],
      },
    ],
  });

  it('parses only visibility=list models with their effort ladders', () => {
    const entries = parseCodexModelsCacheJson(SAMPLE_CACHE);
    assert.equal(entries.length, 2);
    const astra = entries.find((e) => e.id === 'gpt-6.3-astra');
    assert.ok(astra);
    assert.deepEqual(astra.efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
    assert.equal(astra.defaultEffort, 'medium');
    assert.equal(astra.label, 'GPT-6.3-Astra');
    assert.equal(entries.some((e) => e.id === 'hidden-model'), false);
  });

  it('returns empty array for malformed JSON or missing models', () => {
    assert.deepEqual(parseCodexModelsCacheJson(''), []);
    assert.deepEqual(parseCodexModelsCacheJson('not json'), []);
    assert.deepEqual(parseCodexModelsCacheJson('{"models": null}'), []);
    assert.deepEqual(parseCodexModelsCacheJson('{}'), []);
  });
});

describe('codex config.toml parsing', () => {
  it('ignores assignments inside multiline instructions and rejects malformed documents', () => {
    for (const quotes of ['"""', "'''"]) {
      const instructions = [
        `developer_instructions = ${quotes}`,
        'model = "private-example"',
        'model_reasoning_effort = "high"',
        quotes,
      ].join('\n');
      assert.deepEqual(parseCodexConfigToml(instructions), {});
      assert.deepEqual(parseCodexConfigToml(`model = 'actual'\n${instructions}\nmodel_reasoning_effort = "low"`),
        { model: 'actual', reasoningEffort: 'low' });
    }
    assert.deepEqual(parseCodexConfigToml('model = "first"\nmodel = "duplicate"'), {});
    assert.deepEqual(parseCodexConfigToml('model = "actual"\ninvalid = '), {});
  });

  it('reads top-level model and model_reasoning_effort', () => {
    const toml = parseCodexConfigToml(
      [
        'model_reasoning_effort = "max"',
        'service_tier = "default"',
        'model = "gpt-6.3-astra"',
        '',
        '[desktop]',
        'model = "ignored-in-section"',
      ].join('\n')
    );
    assert.equal(toml.model, 'gpt-6.3-astra');
    assert.equal(toml.reasoningEffort, 'max');
  });

  it('gracefully handles missing keys and empty input', () => {
    assert.deepEqual(parseCodexConfigToml(''), {});
    assert.deepEqual(parseCodexConfigToml('service_tier = "default"'), {});
    assert.deepEqual(parseCodexConfigToml('[desktop]\nmodel = "x"'), {});
  });
});

describe('approval-free CLI flags', () => {
  it('codex start passes --dangerously-bypass-approvals-and-sandbox', () => {
    const spec = WORKER_ADAPTERS.codex.buildStartCommand(makeStartParams());
    assert.ok(spec.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.ok(spec.args.includes('--json'));
  });

  it('codex resume passes --dangerously-bypass-approvals-and-sandbox', () => {
    const spec = WORKER_ADAPTERS.codex.buildResumeCommand(makeStartParams(), 'sess-1', 'follow up');
    assert.ok(spec.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  });

  it('droid start keeps --auto high --trust-folder unchanged', () => {
    const spec = WORKER_ADAPTERS.droid.buildStartCommand(makeStartParams());
    const autoIdx = spec.args.indexOf('--auto');
    assert.ok(autoIdx >= 0);
    assert.equal(spec.args[autoIdx + 1], 'high');
    assert.ok(spec.args.includes('--trust-folder'));
    assert.equal(spec.args.includes('--skip-permissions-unsafe'), false);
  });

  it('droid resume keeps --auto high --trust-folder unchanged', () => {
    const spec = WORKER_ADAPTERS.droid.buildResumeCommand(makeStartParams(), 'sess-1', 'follow up');
    const autoIdx = spec.args.indexOf('--auto');
    assert.ok(autoIdx >= 0);
    assert.equal(spec.args[autoIdx + 1], 'high');
    assert.ok(spec.args.includes('--trust-folder'));
  });

  it('claude start passes --dangerously-skip-permissions --verbose --effort', () => {
    const spec = WORKER_ADAPTERS.claude.buildStartCommand(makeStartParams({ reasoningEffort: 'high' }));
    assert.ok(spec.args.includes('--dangerously-skip-permissions'));
    assert.ok(spec.args.includes('--verbose'));
    const effortIdx = spec.args.indexOf('--effort');
    assert.ok(effortIdx >= 0);
    assert.equal(spec.args[effortIdx + 1], 'high');
    assert.ok(spec.args.includes('stream-json'));
  });

  it('claude resume passes --dangerously-skip-permissions --verbose --effort', () => {
    const spec = WORKER_ADAPTERS.claude.buildResumeCommand(
      makeStartParams({ reasoningEffort: 'max' }),
      'sess-9',
      'continue'
    );
    assert.ok(spec.args.includes('--dangerously-skip-permissions'));
    assert.ok(spec.args.includes('--verbose'));
    const effortIdx = spec.args.indexOf('--effort');
    assert.ok(effortIdx >= 0);
    // max collapses onto claude's high rung
    assert.equal(spec.args[effortIdx + 1], 'high');
  });

  it('pi start and resume pass --mode json', () => {
    const start = WORKER_ADAPTERS.pi.buildStartCommand(makeStartParams());
    const modeIdx = start.args.indexOf('--mode');
    assert.ok(modeIdx >= 0);
    assert.equal(start.args[modeIdx + 1], 'json');
    const resume = WORKER_ADAPTERS.pi.buildResumeCommand(makeStartParams(), 'sess-1', 'go on');
    const rIdx = resume.args.indexOf('--mode');
    assert.ok(rIdx >= 0);
    assert.equal(resume.args[rIdx + 1], 'json');
  });
});

describe('mapClaudeEffort', () => {
  it('collapses rich ladders onto low/medium/high', () => {
    assert.equal(mapClaudeEffort('none'), 'low');
    assert.equal(mapClaudeEffort('off'), 'low');
    assert.equal(mapClaudeEffort('minimal'), 'low');
    assert.equal(mapClaudeEffort('low'), 'low');
    assert.equal(mapClaudeEffort('medium'), 'medium');
    assert.equal(mapClaudeEffort('high'), 'high');
    assert.equal(mapClaudeEffort('xhigh'), 'high');
    assert.equal(mapClaudeEffort('max'), 'high');
    assert.equal(mapClaudeEffort('ultra'), 'high');
    assert.equal(mapClaudeEffort('persistent'), 'high');
  });
});

describe('pi JSON event parsing', () => {
  const parse = (line: string) => WORKER_ADAPTERS.pi.parseEventLine(line);

  it('extracts the session id from the session header line', () => {
    const ev = parse(JSON.stringify({ type: 'session', id: 'pi-session-abc' }));
    assert.equal(ev.sessionId, 'pi-session-abc');
    assert.equal(ev.isError, undefined);
  });

  it('extracts assistant text from message_end events', () => {
    const ev = parse(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Here is the result.' },
          ],
          stopReason: 'stop',
        },
      })
    );
    assert.equal(ev.textChunk, 'Here is the result.');
    assert.ok(!ev.isError);
  });

  it('flags errored assistant messages from message_end', () => {
    const ev = parse(
      JSON.stringify({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: 'model overloaded',
        },
      })
    );
    assert.equal(ev.isError, true);
    assert.equal(ev.errorMessage, 'model overloaded');
  });

  it('surfaces tool execution activity', () => {
    const start = parse(JSON.stringify({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 't1', args: {} }));
    assert.equal(start.activity, 'tool: bash');
    const end = parse(JSON.stringify({ type: 'tool_execution_end', toolName: 'bash', isError: true }));
    assert.equal(end.isError, true);
  });

  it('captures handoff JSON candidates in assistant text', () => {
    const handoff = '{"successState":"success","whatWasImplemented":"x"}';
    const ev = parse(
      JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: handoff }], stopReason: 'stop' },
      })
    );
    assert.equal(ev.candidateHandoffJson, handoff);
  });

  it('ignores non-assistant roles for text chunks', () => {
    const ev = parse(
      JSON.stringify({
        type: 'message_end',
        message: { role: 'user', content: [{ type: 'text', text: 'a prompt' }] },
      })
    );
    assert.equal(ev.textChunk, undefined);
  });

  it('falls back to plain text for non-JSON lines', () => {
    const ev = parse('plain output line');
    assert.equal(ev.textChunk, 'plain output line');
  });
});

describe('dynamic model options in detection', () => {
  it('codex detection carries effort ladders when models_cache.json exists', () => {
    invalidateCliCache();
    const clis = detectAllClis({ refreshCache: true });
    const codex = clis.find((c) => c.provider === 'codex');
    assert.ok(codex);
    if (codex.modelOptions && codex.modelOptions.length > 0) {
      // On machines with a populated models_cache.json, every entry either
      // carries its real ladder or degrades to id/label only.
      for (const opt of codex.modelOptions) {
        assert.ok(opt.id);
        assert.ok(opt.label);
        if (opt.supportedReasoningEfforts) {
          assert.ok(Array.isArray(opt.supportedReasoningEfforts));
        }
      }
    }
    // Whatever the machine state, detection must not throw and must return
    // a non-empty suggestedModels fallback.
    assert.ok(codex.suggestedModels.length > 0);
  });

  it('droid detection merges help-derived and custom models without duplicates', () => {
    invalidateCliCache();
    const clis = detectAllClis({ refreshCache: true });
    const droid = clis.find((c) => c.provider === 'droid');
    assert.ok(droid);
    if (droid.available && droid.modelOptions && droid.modelOptions.length > 0) {
      const ids = droid.modelOptions.map((m) => m.id);
      assert.equal(new Set(ids).size, ids.length, 'no duplicate model ids');
    }
  });
});

describe('Antigravity CLI', () => {
  const agy = CLI_ADAPTERS.antigravity;
  const id = '6a0e6e92-9b18-4336-bfb0-1ed12cc2676c';
  const read = (event: unknown) => agy.parseEventLine(JSON.stringify(event));

  it('reads the session, the tools and the final answer', () => {
    assert.equal(read({ event: 'init', conversation_id: id, init: {} }).sessionId, id);
    const step = { conversation_id: id, step_index: 7, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' };
    assert.equal(read({ event: 'step_update', step_update: step }).activity, 'tool: run_command');
    const handoff = '{"whatWasImplemented":"x"}';
    const done = read({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: `${handoff}\n` } });
    assert.deepEqual([done.sessionId, done.isError, done.candidateHandoffJson], [id, false, handoff]);
  });

  it('reports a failed run without taking its session', () => {
    const result = { conversation_id: id, status: 'ERROR', response: '', error: 'conversation not found' };
    const parsed = read({ event: 'result', result });
    assert.deepEqual([parsed.sessionId, parsed.isError, parsed.errorMessage], [undefined, true, 'conversation not found']);
  });

  it('passes the effort only when the model does not name it', () => {
    const args = (model: string) => agy.buildStartCommand(makeStartParams({ model, reasoningEffort: 'high' })).args;
    assert.ok(!args('gemini-4-neon-low').includes('--effort'));
    assert.deepEqual(args('inherit').slice(args('inherit').indexOf('--effort')).slice(0, 2), ['--effort', 'high']);
    assert.ok(!args('inherit').includes('--model'));
    const resume = agy.buildResumeCommand(makeStartParams(), id, 'go on').args;
    assert.equal(resume[resume.indexOf('--conversation') + 1], id);
  });

  it('reads the model list, and nothing from a sign-in notice', () => {
    assert.deepEqual(parseAntigravityModels('gemini-4-neon-high\tGemini Neon (High)\nplain\tPlain\n'), [
      { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)', supportedReasoningEfforts: ['high'], defaultReasoningEffort: 'high' },
      { id: 'plain', label: 'Plain' },
    ]);
    assert.deepEqual(parseAntigravityModels('Error: Please sign in to view available models.'), []);
  });
});
