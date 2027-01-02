import { z } from 'zod';

import { CODEX_SERVICE_TIERS, serviceTierFields } from './service-tier.js';
import { isProjectStatus, STANDARD_STATUSES } from './task-status.js';

// The SDK uses input-mode JSON Schema. Advertise only known keys as before,
// while still stripping extra keys from calls made by older clients.
export function toolObject<T extends z.core.$ZodShape>(shape: T) {
  return z.object(shape).meta({ additionalProperties: false });
}

// Zod 4 can run min/max on any value with a length even after a type error.
// Stop at the field boundary so siblings still report their own errors.
function typedLength<T extends z.ZodString | z.ZodArray>(schema: T) {
  return z.preprocess((input: z.input<T>, ctx) => {
    if (schema.type === 'string' ? typeof input === 'string' : Array.isArray(input)) return input;
    ctx.addIssue({ code: 'invalid_type', expected: schema.type });
    return z.NEVER;
  }, schema);
}

export const NonEmptyStringSchema = typedLength(z.string().min(1));
export const WorkerPromptSchema = typedLength(z.string().min(10));

// v4's int() adds safe-integer limits and url() rewrites the supplied string.
export const IntegerSchema = z.number()
  .refine(Number.isInteger, 'Expected integer, received float')
  .meta({ type: 'integer' });
export const UrlSchema = z.string().refine(value => URL.canParse(value), 'Invalid url').meta({ format: 'uri' });

// Preserve the messages exposed by the SDK for JSON arguments. Explicit
// schema messages (task IDs, Handoff lengths, question context) take priority.
export const toolInputError: z.core.$ZodErrorMap = issue => {
  const input = issue.input;
  const received = input === null ? 'null' : Array.isArray(input) ? 'array' : typeof input;
  switch (issue.code) {
    case 'invalid_type':
      if (input === undefined) return 'Required';
      return `Expected ${issue.expected === 'record' ? 'object' : issue.expected}, received ${received}`;
    case 'invalid_value': {
      if (input === undefined) return 'Required';
      const choices = issue.values.map(value => `'${String(value)}'`).join(' | ');
      return typeof input === 'string'
        ? `Invalid enum value. Expected ${choices}, received '${input}'`
        : `Expected ${choices}, received ${received}`;
    }
    case 'invalid_key':
      return issue.issues[0]?.message;
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${issue.keys.map(key => `'${key}'`).join(', ')}`;
    case 'invalid_format':
      if (issue.format === 'regex') return 'Invalid';
      break;
    case 'too_small':
    case 'too_big': {
      const min = issue.code === 'too_small';
      const limit = min ? issue.minimum : issue.maximum;
      const bound = min ? 'at least' : 'at most';
      if (issue.origin === 'string') return `String must contain ${bound} ${limit} character(s)`;
      if (issue.origin === 'array') return `Array must contain ${bound} ${limit} element(s)`;
      if (issue.origin === 'number') {
        return `Number must be ${min ? 'greater' : 'less'} than${issue.inclusive ? ' or equal to' : ''} ${limit}`;
      }
    }
  }
};

export const TaskStatusSchema = z.union([z.enum(STANDARD_STATUSES), z.string().refine(isProjectStatus)]);

export const TaskPrioritySchema = z.enum(['Urgent', 'High', 'Medium', 'Low']);

export const TaskIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Task ID must be alphanumeric with _ or -, max 64 chars');

/** A task as tools take it: its ID, or its Issue. */
export const TaskRefSchema = z
  .string()
  .regex(/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63}|(?:[\w.-]+\/[\w.-]+)?#[1-9]\d*)$/, 'Task must be an ID such as TASK-188 or MILE-12, or an Issue such as #188 or owner/repo#12');

export const StageSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Stage must be alphanumeric with _ or -, max 64 chars');

const RepoNameWithOwnerSchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'Repository must be owner/repo');

const taskLinkVariants = z.union([
  z.strictObject({ session_id: NonEmptyStringSchema }),
  z.strictObject({ pr_url: UrlSchema, repo: RepoNameWithOwnerSchema.optional() }),
  z.strictObject({
    issue: toolObject({
      owner: NonEmptyStringSchema,
      repo: NonEmptyStringSchema,
      number: IntegerSchema.positive(),
      url: UrlSchema.optional(),
      label: z.string().optional(),
    }),
  }),
  z.strictObject({
    document: toolObject({
      path: NonEmptyStringSchema,
      label: z.string().optional(),
    }),
  }),
  z.strictObject({
    url: toolObject({
      url: UrlSchema,
      label: z.string().optional(),
    }),
  }),
  z.strictObject({
    experiment: toolObject({
      path: NonEmptyStringSchema,
      label: z.string().optional(),
    }),
  }),
]);

// With multiple matching shapes v4 collapses the errors into "Invalid input".
// v3 reported the first branch whose fields had the right types, including
// any extra keys and failed length or URL checks.
export const TaskLinkSchema = z.preprocess((input, ctx) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  if (Object.keys(input).length < 2) return input;
  for (const variant of taskLinkVariants.options) {
    if (!Object.hasOwn(input, Object.keys(variant.shape)[0])) continue;
    const result = variant.safeParse(input);
    if (result.success || result.error.issues.some(issue => issue.code === 'invalid_type')) continue;
    // An unrecognized_keys issue alone would let the pipe run the union again.
    for (const { path, message } of result.error.issues) ctx.addIssue({ code: 'custom', path, message });
    return z.NEVER;
  }
  return input;
}, taskLinkVariants);

export const FieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);

// OpenAI strict structured outputs cannot omit keys, so optional fields arrive
// as explicit null. These schemas accept null and normalize it to undefined so
// the parsed output keeps the original optional-type contract.
function nullishField<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? undefined);
}

export const HandoffCommandRunSchema = toolObject({
  command: NonEmptyStringSchema,
  exitCode: IntegerSchema,
  observation: NonEmptyStringSchema,
});

export const HandoffInteractiveCheckSchema = toolObject({
  action: NonEmptyStringSchema,
  observed: NonEmptyStringSchema,
});

// OpenAI Structured Outputs strict mode requires every property key to appear
// in `required`; optional fields are therefore emitted as `type: [T, "null"]`
// in HANDOFF_JSON_SCHEMA, and the zod schemas below accept null on those fields
// so JSON generated against that schema still validates.
export const HandoffDiscoveredIssueSchema = toolObject({
  severity: z.enum(['blocking', 'non_blocking', 'suggestion']),
  description: NonEmptyStringSchema,
  suggestedFix: nullishField(z.string()),
});

export const HandoffPayloadSchema = toolObject({
  whatWasImplemented: typedLength(
    z.string().min(50, 'whatWasImplemented must be at least 50 characters describing concrete work done')
  ),
  whatWasLeftUndone: z.string(),
  verification: toolObject({
    commandsRun: z.array(HandoffCommandRunSchema),
    interactiveChecks: nullishField(z.array(HandoffInteractiveCheckSchema)),
  }),
  tests: toolObject({
    added: z
      .array(
        toolObject({
          file: NonEmptyStringSchema,
          cases: z.array(
            toolObject({
              name: NonEmptyStringSchema,
              verifies: NonEmptyStringSchema,
            })
          ),
        })
      )
      .optional(),
    updated: z.array(z.string()).optional(),
    coverage: z.string().optional(),
  }).optional(),
  discoveredIssues: z.array(HandoffDiscoveredIssueSchema),
  skillFeedback: toolObject({
    followedProcedure: z.boolean(),
    deviations: z.array(
      toolObject({
        step: NonEmptyStringSchema,
        whatIDidInstead: NonEmptyStringSchema,
        why: NonEmptyStringSchema,
      })
    ),
    suggestedChanges: z.string().optional(),
  }).optional(),
  salientSummary: typedLength(z.string().min(10, 'salientSummary must be at least 10 characters')),
});

export const HandoffSubmissionSchema = toolObject({
  workerId: NonEmptyStringSchema,
  taskId: TaskIdSchema,
  successState: z.enum(['success', 'partial', 'failure']),
  returnToOrchestrator: z.boolean(),
  commitId: nullishField(z.string()),
  repoPath: nullishField(z.string()),
  validatorsPassed: nullishField(z.boolean()),
  handoff: HandoffPayloadSchema,
});

// v4 rejects oversized arrays before inspecting any elements. Restore field
// diagnostics only through the first excess item, never traversing the tail.
function boundedArray<T extends z.ZodType>(items: z.ZodArray<T>, max: number) {
  return z.preprocess((input, ctx) => {
    if (!Array.isArray(input) || input.length <= max) return input;
    ctx.addIssue({ code: 'too_big', origin: 'array', maximum: max, inclusive: true });
    const prefix = items.safeParse(input.slice(0, max + 1));
    if (!prefix.success) {
      for (const issue of prefix.error.issues) ctx.addIssue({ ...issue });
    }
    return z.NEVER;
  }, typedLength(items.max(max)));
}

export const SkillNameSchema = typedLength(z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/));
export const WorkerSkillsSchema = boundedArray(z.array(SkillNameSchema), 5)
  .transform((names) => [...new Set(names)])
  .optional()
  .describe('Omit for automatic skill hints from the task title, [] to disable, or request only these names in order. The user approves each skill in the Inbox before it is first shared. If a requested skill is unavailable, ask the user to check the Inbox, then retry.');

export const WorkerProviderSchema = z.enum([
  'codex',
  'droid',
  'pi',
  'claude',
  'antigravity',
]);

export const ReasoningEffortSchema = z.enum([
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
]);

export const WorkerRoleSchema = z.enum([
  'default',
  'implementation',
  'review',
  'research',
  'verification',
]);

// Keep enum failures at roleOverrides.<key> instead of a single unknown-keys
// error at roleOverrides. The SDK serializes the input side of the pipe.
const overrideRoles = WorkerRoleSchema.exclude(['default']);
export const RoleOverrideKeySchema = z.string().pipe(overrideRoles).meta({ enum: overrideRoles.options });

export const UiLanguagePreferenceSchema = z.enum([
  'auto',
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'de',
  'fr',
  'es',
  'pt-BR',
  'ru',
]);

export const DelegationModeSchema = z.enum(['default', 'balanced', 'extreme']);

export const CodexServiceTierSchema = z.enum(CODEX_SERVICE_TIERS);

export const WorkerProfileSelectionSchema = toolObject({
  provider: WorkerProviderSchema,
  model: NonEmptyStringSchema,
  reasoningEffort: ReasoningEffortSchema,
  serviceTier: CodexServiceTierSchema.optional(),
}).transform(({ serviceTier, ...profile }) => ({
  ...profile, ...serviceTierFields(profile.provider, serviceTier),
}));

// A record skips the value when its key is invalid. For malformed patches
// report both errors at the original key, in the order the caller sent them.
const rolePatchValue = WorkerProfileSelectionSchema.nullable();
const rolePatch = z.partialRecord(RoleOverrideKeySchema, rolePatchValue);
export const RoleOverridePatchSchema = z.preprocess((input, ctx) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  if (Object.keys(input).every(key => Object.hasOwn(overrideRoles.enum, key))) return input;
  const result = rolePatch.safeParse(input);
  if (result.success) return input;
  for (const issue of result.error.issues) {
    ctx.addIssue({ ...issue });
    if (issue.code !== 'invalid_key') continue;
    const key = issue.path[0];
    const value = rolePatchValue.safeParse(Reflect.get(input, key));
    if (!value.success) {
      for (const detail of value.error.issues) ctx.addIssue({ ...detail, path: [key, ...detail.path] });
    }
  }
  return z.NEVER;
}, rolePatch);

export const AskQuestionItemSchema = toolObject({
  header: typedLength(z.string().min(1).max(20)),
  question: NonEmptyStringSchema,
  context: typedLength(z.string().min(5, 'Each question MUST include context explaining why you are asking')),
  detailedContext: z.string().optional(),
  options: typedLength(z.array(NonEmptyStringSchema).min(1)),
  multiSelect: z.boolean().optional(),
  mergeAction: toolObject({
    optionIndex: z.int().nonnegative(),
    repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    prNumbers: boundedArray(z.array(z.int().positive()).min(1), 20)
      .refine(numbers => new Set(numbers).size === numbers.length, 'Duplicate PR numbers')
      .meta({ uniqueItems: true }),
  }).optional(),
}).superRefine(({ mergeAction, options, multiSelect }, ctx) => {
  if (!mergeAction) return;
  if (multiSelect) {
    ctx.addIssue({ code: 'custom', path: ['multiSelect'], message: 'mergeAction requires single selection' });
  }
  if (mergeAction.optionIndex >= options.length) {
    ctx.addIssue({ code: 'custom', path: ['mergeAction', 'optionIndex'], message: 'Option index out of range' });
  }
}).meta({ additionalProperties: false });

export const QuestionsSchema = boundedArray(z.array(AskQuestionItemSchema).min(1), 4);

// OpenAI Structured Outputs strict mode rules enforced here:
// every object sets additionalProperties: false and lists ALL of its
// properties keys in required; genuinely optional fields accept null so the
// model can always emit them (`type: ['string', 'null']` unions).
export const HANDOFF_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['successState', 'returnToOrchestrator', 'commitId', 'validatorsPassed', 'handoff'],
  properties: {
    successState: { type: 'string', enum: ['success', 'partial', 'failure'] },
    returnToOrchestrator: { type: 'boolean' },
    commitId: { type: ['string', 'null'] },
    validatorsPassed: { type: ['boolean', 'null'] },
    handoff: {
      type: 'object',
      additionalProperties: false,
      required: [
        'whatWasImplemented',
        'whatWasLeftUndone',
        'verification',
        'discoveredIssues',
        'salientSummary',
      ],
      properties: {
        whatWasImplemented: { type: 'string', minLength: 50 },
        whatWasLeftUndone: { type: 'string' },
        verification: {
          type: 'object',
          additionalProperties: false,
          required: ['commandsRun', 'interactiveChecks'],
          properties: {
            commandsRun: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['command', 'exitCode', 'observation'],
                properties: {
                  command: { type: 'string' },
                  exitCode: { type: 'integer' },
                  observation: { type: 'string' },
                },
              },
            },
            interactiveChecks: {
              type: ['array', 'null'],
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['action', 'observed'],
                properties: {
                  action: { type: 'string' },
                  observed: { type: 'string' },
                },
              },
            },
          },
        },
        discoveredIssues: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['severity', 'description', 'suggestedFix'],
            properties: {
              severity: { type: 'string', enum: ['blocking', 'non_blocking', 'suggestion'] },
              description: { type: 'string' },
              suggestedFix: { type: ['string', 'null'] },
            },
          },
        },
        salientSummary: { type: 'string', minLength: 10 },
      },
    },
  },
} as const;
