import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { HANDOFF_JSON_SCHEMA, HandoffSubmissionSchema } from '../../core/server/schemas.js';
import { HANDOFF_EXAMPLE, buildWorkerBrief } from '../../core/server/workers/adapters.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { containsTemplatePlaceholder, WorkerRunner } from '../../core/server/workers/runner.js';
import type { WorkerRunMeta } from '../../core/server/types.js';

type JsonSchemaObject = {
  type?: unknown;
  additionalProperties?: unknown;
  required?: unknown;
  properties?: Record<string, unknown>;
  items?: unknown;
};

function walkObjects(schema: unknown, pathStr: string, violations: string[]): void {
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => walkObjects(item, `${pathStr}[${index}]`, violations));
    return;
  }
  if (typeof schema !== 'object' || schema === null) return;
  const node = schema as JsonSchemaObject;
  const isObjectType = node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'));
  if (isObjectType && node.properties) {
    if (node.additionalProperties !== false) {
      violations.push(`${pathStr}: additionalProperties must be false`);
    }
    const required = Array.isArray(node.required) ? (node.required as string[]) : [];
    for (const key of Object.keys(node.properties)) {
      if (!required.includes(key)) {
        violations.push(`${pathStr}: required is missing property key '${key}'`);
      }
    }
    for (const [key, child] of Object.entries(node.properties)) {
      walkObjects(child, `${pathStr}.${key}`, violations);
    }
  } else {
    if (node.properties) {
      for (const [key, child] of Object.entries(node.properties)) {
        walkObjects(child, `${pathStr}.${key}`, violations);
      }
    }
    if (node.items) walkObjects(node.items, `${pathStr}.items`, violations);
  }
}

describe('HANDOFF_JSON_SCHEMA OpenAI strict compliance', () => {
  it('every object node has additionalProperties: false and required covering all properties keys', () => {
    const violations: string[] = [];
    walkObjects(HANDOFF_JSON_SCHEMA, 'root', violations);
    assert.deepEqual(violations, []);
  });

  it('embeds a strict but recognizable example for both delivery modes', () => {
    function check(value: unknown, schema: unknown) {
      const node = schema as JsonSchemaObject & { enum?: string[]; minLength?: number };
      if (node.properties) {
        const record = value as Record<string, unknown>;
        assert.deepEqual(Object.keys(record).sort(), [...(node.required as string[])].sort());
        for (const [key, child] of Object.entries(node.properties)) check(record[key], child);
      }
      if (Array.isArray(value)) value.forEach((item) => check(item, node.items));
      if (node.enum) assert.ok(node.enum.includes(value as string));
      if (node.minLength) assert.ok(typeof value === 'string' && value.length >= node.minLength);
    }

    for (const finalResponseAsJson of [true, false]) {
      const brief = buildWorkerBrief({
        workerId: 'wrk_test', taskId: 'TASK-1', sharedDir: '/tmp', handoffOutputPath: '/tmp/result',
        prompt: 'test', finalResponseAsJson,
      });
      const example = JSON.parse(brief.slice(brief.indexOf('{'), brief.lastIndexOf('}') + 1));
      assert.deepEqual(example, JSON.parse(HANDOFF_EXAMPLE));
      check(example, HANDOFF_JSON_SCHEMA);
      assert.equal(example.successState, 'success');
      assert.equal(example.commitId, null);
      assert.equal(example.validatorsPassed, null);
      assert.equal(example.handoff.verification.interactiveChecks, null);
      assert.ok(example.handoff.discoveredIssues.length);
      assert.ok(containsTemplatePlaceholder(example.handoff.whatWasImplemented));
      HandoffSubmissionSchema.parse({ workerId: 'wrk_test', taskId: 'TASK-1', ...example });
    }
  });

  it('declares optional fields as null-union types so strict required keys can always be emitted', () => {
    const props = (HANDOFF_JSON_SCHEMA as { properties: Record<string, { type?: unknown }> }).properties;
    assert.deepEqual(props.commitId.type, ['string', 'null']);
    assert.deepEqual(props.validatorsPassed.type, ['boolean', 'null']);
    const issueItems = (HANDOFF_JSON_SCHEMA as any).properties.handoff.properties.discoveredIssues.items;
    assert.deepEqual(issueItems.properties.suggestedFix.type, ['string', 'null']);
    assert.ok(issueItems.required.includes('suggestedFix'));
    const verification = (HANDOFF_JSON_SCHEMA as any).properties.handoff.properties.verification;
    assert.ok(verification.required.includes('interactiveChecks'));
    assert.deepEqual(verification.properties.interactiveChecks.type, ['array', 'null']);
  });
});

describe('HandoffSubmissionSchema null compatibility', () => {
  function validHandoff(overrides: Record<string, unknown> = {}) {
    return {
      workerId: 'wrk_test',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented:
          'Implemented strict OpenAI JSON schema compliance for the handoff output schema and placeholder rejection.',
        whatWasLeftUndone: '',
        verification: {
          commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'All tests passed' }],
        },
        discoveredIssues: [],
        salientSummary: 'Schema hardened and verified.',
      },
      ...overrides,
    };
  }

  it('accepts commitId and validatorsPassed as null', () => {
    const result = HandoffSubmissionSchema.safeParse(validHandoff({ commitId: null, validatorsPassed: null }));
    assert.equal(result.success, true, JSON.stringify(result.success ? {} : result.error.issues));
  });

  it('accepts omitted optional fields', () => {
    const result = HandoffSubmissionSchema.safeParse(validHandoff());
    assert.equal(result.success, true);
  });

  it('accepts discoveredIssues entries with null or omitted suggestedFix', () => {
    const withNull = validHandoff();
    (withNull.handoff as Record<string, unknown>).discoveredIssues = [
      { severity: 'non_blocking', description: 'Minor edge case', suggestedFix: null },
    ];
    assert.equal(HandoffSubmissionSchema.safeParse(withNull).success, true);

    const omitted = validHandoff();
    (omitted.handoff as Record<string, unknown>).discoveredIssues = [
      { severity: 'suggestion', description: 'Could be improved' },
    ];
    assert.equal(HandoffSubmissionSchema.safeParse(omitted).success, true);
  });

  it('accepts interactiveChecks as null, array, or omitted', () => {
    const asNull = validHandoff();
    (asNull.handoff.verification as Record<string, unknown>).interactiveChecks = null;
    assert.equal(HandoffSubmissionSchema.safeParse(asNull).success, true);

    const asArray = validHandoff();
    (asArray.handoff.verification as Record<string, unknown>).interactiveChecks = [
      { action: 'Clicked the button', observed: 'Dialog opened' },
    ];
    assert.equal(HandoffSubmissionSchema.safeParse(asArray).success, true);
  });

  it('accepts a full strict-schema-shaped payload with all required keys present', () => {
    const payload = validHandoff({
      commitId: 'abc123',
      validatorsPassed: true,
    });
    (payload.handoff.verification as Record<string, unknown>).interactiveChecks = null;
    (payload.handoff as Record<string, unknown>).discoveredIssues = [
      { severity: 'non_blocking', description: 'Something small', suggestedFix: null },
    ];
    const result = HandoffSubmissionSchema.safeParse(payload);
    assert.equal(result.success, true, JSON.stringify(result.success ? {} : result.error.issues));
  });
});

describe('containsTemplatePlaceholder', () => {
  it('detects angle-bracket template placeholders', () => {
    assert.equal(containsTemplatePlaceholder('<at least 50 characters describing concrete work done>'), true);
    assert.equal(containsTemplatePlaceholder('<1-4 concise sentences>'), true);
  });

  it('detects bare ellipsis placeholders', () => {
    assert.equal(containsTemplatePlaceholder('...'), true);
    assert.equal(containsTemplatePlaceholder('…'), true);
    assert.equal(containsTemplatePlaceholder('  ...  '), true);
  });

  it('detects placeholders nested inside handoff-shaped objects', () => {
    const template = {
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: '<at least 50 characters describing concrete work done>',
        whatWasLeftUndone: '',
        verification: { commandsRun: [{ command: '...', exitCode: 0, observation: '...' }] },
        discoveredIssues: [{ severity: 'non_blocking', description: '...', suggestedFix: '...' }],
        salientSummary: '<1-4 concise sentences>',
      },
    };
    assert.equal(containsTemplatePlaceholder(template), true);
  });

  it('does not flag realistic handoff content', () => {
    const real = {
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented:
          'Implemented strict schema compliance and placeholder rejection, added unit tests for both behaviors.',
        whatWasLeftUndone: '',
        verification: {
          commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'All 12 tests passed' }],
        },
        discoveredIssues: [
          {
            severity: 'non_blocking',
            description: 'pi CLI event parser does not yet stream incrementally',
            suggestedFix: 'Align with native JSON event format in phase 2',
          },
        ],
        salientSummary: 'Fixed the strict schema bug and verified with the full test suite.',
      },
    };
    assert.equal(containsTemplatePlaceholder(real), false);
  });

  it('does not flag plain angle brackets or unrelated strings', () => {
    assert.equal(containsTemplatePlaceholder('<html>'), false);
    assert.equal(containsTemplatePlaceholder('a < b'), false);
    assert.equal(containsTemplatePlaceholder(''), false);
    assert.equal(containsTemplatePlaceholder('Some commands output ... in the middle of text'), false);
  });

  it('does not flag non-string scalars', () => {
    assert.equal(containsTemplatePlaceholder(null), false);
    assert.equal(containsTemplatePlaceholder(0), false);
    assert.equal(containsTemplatePlaceholder(true), false);
  });
});

describe('tryCollectHandoff placeholder rejection', () => {
  it('written schema file stays strict-compliant', () => {
    // The schema is serialized to disk for codex --output-schema; verify the
    // serialized JSON round-trips with identical strict structure.
    const serialized = JSON.parse(JSON.stringify(HANDOFF_JSON_SCHEMA));
    const violations: string[] = [];
    walkObjects(serialized, 'root', violations);
    assert.deepEqual(violations, []);
  });

  it('end-to-end: template JSON passes zod length gates but is caught by placeholder detection', () => {
    // Regression guard: the template itself would validate, which is exactly
    // why the placeholder pre-filter must run first.
    const template = {
      workerId: 'wrk_test',
      taskId: 'TASK-1',
      successState: 'success',
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: '<at least 50 characters describing concrete work done>',
        whatWasLeftUndone: '',
        verification: { commandsRun: [{ command: '...', exitCode: 0, observation: '...' }] },
        discoveredIssues: [],
        salientSummary: '<1-4 concise sentences>',
      },
    };
    assert.equal(
      containsTemplatePlaceholder(template),
      true,
      'template must be rejected before zod validation'
    );
  });

  it('tryCollectHandoff rejects the echoed template and accepts a real handoff', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-collect-')));
    try {
      const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
      const runner = new WorkerRunner(store);
      const meta: WorkerRunMeta = {
        workerId: 'wrk_collect',
        taskId: 'TASK-1',
        taskSource: 'native',
        title: 't',
        role: 'default',
        provider: 'codex',
        model: 'm',
        reasoningEffort: 'high',
        status: 'running',
        orchestratorNotified: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as WorkerRunMeta;

      type CollectFn = (
        meta: WorkerRunMeta,
        handoffOutputPath: string,
        lastMessagePath: string,
        candidateText: string
      ) => unknown;
      const collect = (runner as unknown as { tryCollectHandoff: CollectFn }).tryCollectHandoff.bind(runner);
      const handoffOutputPath = path.join(dir, 'handoff.json');
      const lastMessagePath = path.join(dir, 'last.txt');

      const templateJson = HANDOFF_EXAMPLE;
      fs.writeFileSync(handoffOutputPath, templateJson, 'utf8');
      assert.equal(
        collect(meta, handoffOutputPath, lastMessagePath, ''),
        null,
        'verbatim template must not be collected as a handoff'
      );

      const realJson = JSON.stringify({
        successState: 'success',
        returnToOrchestrator: true,
        commitId: null,
        validatorsPassed: true,
        handoff: {
          whatWasImplemented:
            'Implemented the strict OpenAI schema shape and the template placeholder pre-filter with tests.',
          whatWasLeftUndone: '',
          verification: {
            commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'All tests passed' }],
            interactiveChecks: null,
          },
          discoveredIssues: [],
          salientSummary: 'Strict schema fixed; placeholder rejection verified.',
        },
      });
      fs.writeFileSync(handoffOutputPath, realJson, 'utf8');
      const collected = collect(meta, handoffOutputPath, lastMessagePath, '') as {
        successState?: string;
        handoff?: { whatWasImplemented?: string };
      } | null;
      assert.ok(collected, 'a real handoff with null optional fields must be collected');
      assert.equal(collected.successState, 'success');
      assert.ok((collected.handoff?.whatWasImplemented ?? '').includes('strict OpenAI schema'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
