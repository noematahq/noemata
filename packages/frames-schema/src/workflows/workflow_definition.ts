import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { SecretDefinition } from '../secrets/secret_definition.ts';
import type { PinnedConnector } from '../connectors/pinned_connector.ts';
import { NODE_ID_PATTERN, workflowsDocument } from '../schema_documents.ts';
import { SET_WORKFLOW_STATE_TYPE } from '../blocks/nodes/expressions/set_workflow_state/set_workflow_state_schema.ts';
import { WORKFLOW_STATE_TYPE } from '../blocks/nodes/expressions/workflow_state/workflow_state_schema.ts';
import {
  invocationStepSchema,
  templateExpressionSchema,
  type TemplateExpression,
  type InvocationStep,
} from '../effects/template_expression.ts';
import {
  contextExtendSchema,
  type ContextExtend,
} from '../blocks/nodes/blocks/context/context_extend_schema.ts';
import type { TemplatesDefinition } from '../templates/templates_definition.ts';
import {
  templateUseInputSchema,
  type TemplateUseInput,
} from '../templates/use_template_input_schema.ts';
import { workflowThenSchema, type WorkflowThen } from './workflow_then.ts';
import type {
  DetectionAppears,
  DetectionValueChange,
  DetectionDefinition,
  DetectionBurnRate,
  DetectionChanges,
  DetectionDisappears,
  DetectionExtract,
  DetectionThreshold,
} from './detection/detection_schema.ts';
import {
  detectionAppearsSchema,
  detectionValueChangeSchema,
  detectionDefinitionSchema,
  detectionBurnRateSchema,
  detectionChangesSchema,
  detectionDisappearsSchema,
  detectionExtractSchema,
  detectionThresholdSchema,
} from './detection/detection_schema.ts';
import type { WorkflowDuration } from './workflow_duration.ts';
import { workflowDurationSchema } from './workflow_duration.ts';
import {
  workflowScheduleSchema,
  type ResolvedWorkflowSchedule,
  type WorkflowSchedule,
} from './workflow_schedule.ts';

/**
 * The run's steps: position 0 is the initial input — any expression, evaluated
 * opaquely (a query, a full `@expr/pipeline`, a literal) — and every later
 * position is an operator or effect receiving the previous step's checkpoint
 * as its `from`. **Each position is one checkpoint**: its settled output is
 * journaled before the next step starts, so authors choose the durability
 * grain — collapse a pure sequence into one step with the `@expr/pipeline`
 * operator form, or split it for finer resume points. A single-element list
 * is valid: a bare expression whose checkpointed output is the run's result.
 */
export type WorkflowStepsInput = [TemplateExpression, ...InvocationStep[]];

const workflowStepsInputSchema = ts.exact<WorkflowStepsInput>()(
  workflowsDocument.def(
    'WorkflowSteps',
    ts.array(invocationStepSchema, {
      prefixItems: [ts.lazy(() => templateExpressionSchema)],
      minItems: 1,
    }) as unknown as Schema<WorkflowStepsInput>,
  ),
);

/**
 * What a run executes. External variant: `steps` is the general checkpointed
 * pipeline; `detect` is a declarative detection (see `dev-docs/detections.md`
 * §2), which the executor folds into one internal checkpointed step. Each
 * detection variant is also a top-level key — `{ extract: … }` is sugar for
 * `{ detect: { extract: … } }` — normalized by {@link normalizeWorkflowExecute}.
 */
export type WorkflowExecute =
  | { steps: WorkflowStepsInput }
  | { detect: DetectionDefinition }
  | { extract: DetectionExtract }
  | { threshold: DetectionThreshold }
  | { appears: DetectionAppears }
  | { value_change: DetectionValueChange }
  | { disappears: DetectionDisappears }
  | { changes: DetectionChanges }
  | { burn_rate: DetectionBurnRate };

export const workflowExecuteSchema = ts.exact<WorkflowExecute>()(
  workflowsDocument.def(
    'WorkflowExecute',
    ts.taggedUnion([
      ts.robject({ steps: workflowStepsInputSchema }),
      ts.robject({ detect: detectionDefinitionSchema }),
      ts.robject({ extract: detectionExtractSchema }),
      ts.robject({ threshold: detectionThresholdSchema }),
      ts.robject({ appears: detectionAppearsSchema }),
      ts.robject({ value_change: detectionValueChangeSchema }),
      ts.robject({ disappears: detectionDisappearsSchema }),
      ts.robject({ changes: detectionChangesSchema }),
      ts.robject({ burn_rate: detectionBurnRateSchema }),
    ]),
  ),
);

/** {@link WorkflowExecute} with the variant sugar folded into `detect`. */
export type NormalizedWorkflowExecute =
  { steps: WorkflowStepsInput } | { detect: DetectionDefinition };

/**
 * Fold the detection-variant sugar: `{ extract: … }` becomes
 * `{ detect: { extract: … } }`, so both spellings run — and hash — as the
 * same detection. Everything past the schema consumes this form.
 */
export function normalizeWorkflowExecute(execute: WorkflowExecute): NormalizedWorkflowExecute {
  if ('extract' in execute) {
    return { detect: { extract: execute.extract } };
  }
  if ('threshold' in execute) {
    return { detect: { threshold: execute.threshold } };
  }
  if ('appears' in execute) {
    return { detect: { appears: execute.appears } };
  }
  if ('value_change' in execute) {
    return { detect: { value_change: execute.value_change } };
  }
  if ('disappears' in execute) {
    return { detect: { disappears: execute.disappears } };
  }
  if ('changes' in execute) {
    return { detect: { changes: execute.changes } };
  }
  if ('burn_rate' in execute) {
    return { detect: { burn_rate: execute.burn_rate } };
  }
  return execute;
}

/**
 * A workflow guide is Markdown, Markdown with `extend` bindings, or `{ use }`
 * to select a block template. Relative refs in Markdown `block` cells and
 * `{ use }` resolve against the workflow file. `@expr/from_workflows` returns
 * the rendered block in its `GuideBlock` column.
 */
export type WorkflowGuide = string | WorkflowMarkdownGuide | { use: TemplateUseInput };

/**
 * Markdown with context bindings for its `frame:` links and cells, using the
 * same `extend` format as `@block/md`.
 */
export interface WorkflowMarkdownGuide {
  text: string;
  extend: ContextExtend;
}

const workflowGuideSchema = ts.exact<WorkflowGuide>()(
  workflowsDocument.def(
    'WorkflowGuide',
    ts.oneOf([
      ts.string(),
      ts.object(
        { text: ts.string(), extend: ts.lazy(() => contextExtendSchema) },
        { required: ['text', 'extend'], additionalProperties: false },
      ),
      ts.object(
        { use: ts.lazy(() => templateUseInputSchema) },
        { required: ['use'], additionalProperties: false },
      ),
    ]),
  ),
);

/** A configured workflow's identity, trigger, and lifecycle. */
export interface WorkflowConfiguration {
  /** A connection or named connections evaluated over execution output. */
  then?: WorkflowThen;
  /** Display title: a short name for the workflow, such as `Slow workflows`. */
  title: string;
  /** What the workflow measures or does, one or two sentences. */
  description?: string;
  /** Guidance for the workflow and its results. */
  guide?: WorkflowGuide;
  /**
   * Whether the scheduler runs this workflow. An `.overrides` overlay can
   * enable or disable it without editing the shipped definition.
   */
  enabled: boolean;
  /**
   * When runs start: a {@link WorkflowSchedule}, or `false` for a workflow
   * with no schedule. The key is required so the absence of a schedule is an
   * explicit choice. A workflow without a schedule never runs today; UI and
   * API triggers are planned as the way to invoke one.
   */
  schedule: false | WorkflowSchedule;
  /**
   * Maximum execution time for one run. Scheduled runs are always bounded by
   * the shorter of this value and their current cadence interval; when omitted,
   * the cadence interval is the deadline. Unscheduled runs default to 60s.
   */
  timeout?: WorkflowDuration;
  /**
   * The generation of this workflow's carried state (its
   * `@expr/workflow_state` map). Defaults to
   * `1`. Bump it when an edit changes what the state means — a new
   * `group_by`, a renamed key, a level set that no longer matches — and the
   * next occurrence starts from empty state instead of seeding from the
   * previous generation's; a run that started under the old version is
   * abandoned rather than resumed. Nothing bumps it for you: an edit that
   * keeps the state shape leaves it alone, and the state carries on.
   */
  version?: number;
}

/** A reference to a reusable workflow template and the inputs bound into it. */
export interface WorkflowUse {
  ref: string;
  params?: Record<string, unknown>;
}

/**
 * Authored `use` value: a bare string ref (shorthand for a `reference`
 * template with no params) or the object form (`{ ref, params? }`).
 * String form is rejected at resolve time when the referenced template is
 * `partial` — mirroring `@block/use` / `@expr/use`.
 */
export type WorkflowUseInput = string | WorkflowUse;

/** A workflow as authored in a frame or `*.workflows.json` file. */
export type AuthoredWorkflowDefinition = WorkflowConfiguration &
  ({ execute: WorkflowExecute } | { use: WorkflowUseInput });

/** The template provenance pinned beside a resolved execution in the run journal. */
export interface ResolvedWorkflowTemplate {
  ref: string;
  params: Record<string, unknown>;
}

/** A concrete workflow ready for scheduling, execution, and journaling. */
export interface WorkflowDefinition extends WorkflowConfiguration {
  /** The authored schedule, resolved by {@link resolveWorkflowSchedule}. */
  schedule: false | ResolvedWorkflowSchedule;
  /** What a run executes: a step pipeline, or a declarative detection. */
  execute: WorkflowExecute;
  /** Present when {@link execute} was resolved from an authored template use. */
  template?: ResolvedWorkflowTemplate;
  /** Template documents pinned for nested uses in inline and template-based execution; absent when none are loaded. */
  template_sources?: Array<{ file_id: string; templates: TemplatesDefinition }>;
  /** Referenced secret declarations pinned at definition load; absent when none are used. */
  secret_sources?: Record<string, SecretDefinition>;
  /** Connectors the execution and its branches invoke, keyed by ref; absent when none are used. */
  connector_sources?: Record<string, PinnedConnector>;
}

/** The state generation a definition runs under — {@link WorkflowDefinition.version}, defaulted. */
export function workflowVersion(definition: WorkflowDefinition): number {
  return definition.version ?? 1;
}

/**
 * Whether a run of this workflow reads or writes the workflow's carried
 * state, which is what makes its occurrences a chain: each seeds from its
 * predecessor's export, so they must run in order and one at a time. A
 * pipeline carries state iff any step reads or writes
 * `@expr/workflow_state` or `@expr/set_workflow_state`, at any depth. A stateless workflow's occurrences
 * may run concurrently, in any order, on any instance.
 */
export function isStatefulWorkflow(definition: WorkflowDefinition): boolean {
  return isStatefulExecute(normalizeWorkflowExecute(definition.execute));
}

/** {@link isStatefulWorkflow} for a normalized execute. */
export function isStatefulExecute(execute: NormalizedWorkflowExecute): boolean {
  if ('detect' in execute) {
    // The identity variants always carry the seen set, `changes` its
    // cursors, and `burn_rate` its lattice machine; a threshold is stateful
    // exactly when it carries an alert lifecycle.
    if (
      'appears' in execute.detect ||
      'value_change' in execute.detect ||
      'disappears' in execute.detect ||
      'changes' in execute.detect ||
      'burn_rate' in execute.detect
    ) {
      return true;
    }
    return 'threshold' in execute.detect && execute.detect.threshold.alert !== undefined;
  }
  return carriesState(execute.steps);
}

function carriesState(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(carriesState);
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.entries(value).some(
    ([key, nested]) =>
      key === WORKFLOW_STATE_TYPE || key === SET_WORKFLOW_STATE_TYPE || carriesState(nested),
  );
}

const workflowConfigurationFields = {
  then: workflowThenSchema,
  title: ts.string(),
  description: ts.string(),
  guide: workflowGuideSchema,
  enabled: ts.boolean(),
  schedule: ts.oneOf([ts.boolean(false), workflowScheduleSchema]),
  timeout: workflowDurationSchema,
  version: ts.number({ minimum: 1, multipleOf: 1 }),
} as const;

// `params` is an open `Record<string, unknown>`; a Definition annotation keeps
// that boundary typed without asking `ts.exact` to equate `ts.any()` to unknown.
const workflowUseSchema: Definition<WorkflowUse> = workflowsDocument.def(
  'WorkflowUse',
  ts.object(
    {
      ref: ts.string(),
      params: ts.object({}, { additionalProperties: ts.any() }),
    },
    { required: ['ref'], additionalProperties: false },
  ),
);

/**
 * The authored input shape: a bare ref string, or the `{ ref, params? }`
 * object. The string form is a shorthand for a `reference` template with no
 * params; a string pointing at a `partial` template is rejected at resolve
 * time so the two shapes stay unambiguous.
 */
export const workflowUseInputSchema: Definition<WorkflowUseInput> = workflowsDocument.def(
  'WorkflowUseInput',
  ts.oneOf([ts.string(), workflowUseSchema]),
);

export const authoredWorkflowDefinitionSchema = ts.exact<AuthoredWorkflowDefinition>()(
  workflowsDocument.def(
    'AuthoredWorkflowDefinition',
    ts.oneOf([
      ts.object(
        { ...workflowConfigurationFields, execute: workflowExecuteSchema },
        { required: ['title', 'enabled', 'schedule', 'execute'], additionalProperties: false },
      ),
      ts.object(
        { ...workflowConfigurationFields, use: workflowUseInputSchema },
        { required: ['title', 'enabled', 'schedule', 'use'], additionalProperties: false },
      ),
    ]),
  ),
);

/**
 * Named workflows, keyed by name. A name is addressable as
 * `<file-id>#<name>` and travels into occurrence claim keys, journal rows, and
 * URLs, so it is constrained to {@link NODE_ID_PATTERN}.
 */
export interface WorkflowsDefinition {
  [name: string]: AuthoredWorkflowDefinition;
}

// Annotated rather than ts.exact: an index-signature map from
// additionalProperties doesn't infer exactly — the templates maps set the precedent.
export const workflowsDefinitionSchema: Definition<WorkflowsDefinition> = workflowsDocument.def(
  'WorkflowsDefinition',
  ts.object(
    {},
    {
      additionalProperties: authoredWorkflowDefinitionSchema,
      propertyNames: ts.string({ pattern: NODE_ID_PATTERN.source }),
    },
  ),
);
