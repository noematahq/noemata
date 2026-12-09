import type { CommandSpec } from '@noemata/commands/command.ts';
import {
  deploymentRevisionSelectorSchema,
  type DeploymentRevisionSelector,
} from '@noemata/cwd/deployment/revision';
import { DURATION_PATTERN, type Duration } from '@noemata/std/duration.ts';
import { ts, type Schema } from '@noemata/tinyschema';
import {
  evaluatedKindEntrySchema,
  type EvaluatedKindEntry,
} from '../db/resources/resource_entry_fields.ts';

/**
 * One level of a plan demand record (`noemata.db.plan_demand`): the demand of
 * a level that reads one view table, with each expression as SQL text over
 * the physical columns, or the physical table and the code of the refusal of
 * a level whose demand the record does not describe. `view_table` identifies
 * the view table the level read as `<frame>#<name>`. Older records omit it.
 */
export type PlanDemandLevelInput =
  | {
      table: string;
      view_table?: string;
      timestamp?: string;
      group_by: string[];
      where: string[];
      aggregates: string[];
      rows: string[];
    }
  | { table: string; view_table?: string; refused: string };

/** The body of a plan demand record: the plan ID and the demand of its levels. */
export interface PlanDemandRecordInput {
  plan: string;
  levels: PlanDemandLevelInput[];
}

/** The current demand record of one plan (`LatestDemand` of `plan_demands`). */
export interface PlanDemandInput {
  plan: string;
  /** The record body as JSON text, or as an object. */
  demand: string | PlanDemandRecordInput;
}

/**
 * The executions of one plan with one bucket width and one window length by
 * one page, one workflow, or neither, matching the groups in
 * `statement_costs`. Costs cover the whole statement.
 */
export interface PlanExecutionInput {
  plan: string;
  /** The bucket width in seconds (`BucketSeconds`); `0` for a statement without a time bucket. */
  bucket_seconds: number;
  /** The window length in seconds (`WindowSeconds`); `0` for a statement without a window. */
  window_seconds: number;
  /** The frame ID of the page that ran the executions (`FrameId`); absent or empty for none. */
  frame_id?: string;
  /** The ref of the workflow that ran the executions (`WorkflowRef`); absent or empty for none. */
  workflow?: string;
  /** The number of executions. */
  count: number;
  read_rows: number;
  read_bytes: number;
  /**
   * The summed server time in milliseconds: the wall time ClickHouse reports
   * for each statement (`elapsed_ns` in the HTTP summary header, recorded on
   * the span as `noemata.db.server_elapsed_s`).
   */
  server_ms: number;
}

/** A declaration passed to `resource analyze` that no resources file holds, or that replaces an entry. */
export interface ResourceDeclarationInput {
  /**
   * Declaration reference, `<resources file>#<key>`. The file need not
   * exist. The store derives the frame that hosts the entry from the path.
   */
  ref: string;
  /** Whether the deployment installs the resource. The analysis installs it either way. */
  enabled: boolean;
  resource: EvaluatedKindEntry;
}

/** The inputs of `resource analyze`. */
export interface ResourceAnalyzeOptions {
  /**
   * The demand record of each plan. A host that can query the deployment
   * reads the records of the last {@link window} when this and
   * {@link executions} are both absent.
   */
  demands?: PlanDemandInput[];
  /** The executions of each plan, bucket width and window length. Read like {@link demands}. */
  executions?: PlanExecutionInput[];
  /** The period a host reads {@link demands} and {@link executions} over; `24h` when absent. */
  window?: Duration;
  /**
   * The end of the window each level compiles under, in Unix milliseconds.
   * The caller's clock when absent.
   */
  reference_time?: number;
  /** References, `<resources file>#<key>`, of the declarations to report; every declaration when absent. */
  resource_refs?: string[];
  /** Declarations no resources file holds, or that replace the entry of their ref. */
  resources?: ResourceDeclarationInput[];
  /** Whether disabled entries are analyzed as if enabled and reported as advice. `true` when absent. */
  include_disabled?: boolean;
  /**
   * What the CLI summary lists: one row per declaration (`declaration`, the
   * default) or one row per page and workflow with the declarations that
   * answer its plans (`consumer`). The result holds both either way.
   */
  by?: 'declaration' | 'consumer';
  /**
   * The deployment revision beneath the user's draft. The API server defaults
   * to `latest`. The browser reads the workspace's pinned revision. The CLI
   * reads the checkout and has no flag for this option.
   */
  revision?: DeploymentRevisionSelector;
}

/** The executions of statements and their whole-statement costs. */
export interface AnalyzeCost {
  executions: number;
  read_rows: number;
  read_bytes: number;
  /** The summed server time in milliseconds, as {@link PlanExecutionInput.server_ms}. */
  server_ms: number;
}

/**
 * The page or workflow that ran executions. An execution row with a
 * `workflow` belongs to the workflow, one with only a `frame_id` to the page.
 */
export type AnalyzeConsumer = { page: { frame_id: string } } | { workflow: { ref: string } };

/** The costs of the executions of one consumer, or of executions without one (`consumer: null`). */
export interface ConsumerCost extends AnalyzeCost {
  consumer: AnalyzeConsumer | null;
}

/** A plan that a declaration answers, with the costs of the executions it answers. */
export interface AnsweredPlan extends AnalyzeCost {
  plan: string;
  /** The costs of {@link AnsweredPlan} by consumer, ordered by server time. */
  consumers: ConsumerCost[];
}

/** A declaration that answers plans of a consumer, with the costs of the consumer's executions of those plans. */
export interface ConsumerDeclaration extends AnalyzeCost {
  /** Declaration reference, `<resources file>#<key>`. */
  ref: string;
}

/** What the reported declarations answer of one consumer's executions. */
export interface ConsumerAnalysis {
  consumer: AnalyzeConsumer;
  /** The sums over every execution row of the consumer. */
  totals: AnalyzeCost;
  /** The declarations that answer at least one of the consumer's plans, ordered by server time. */
  declarations: ConsumerDeclaration[];
}

/** The plans for which a declaration's resource was not read, by skip code. */
export interface SkippedPlans {
  /**
   * A rollup refusal code of the compile (`grain`, `dimension`, …) or a code
   * of the analysis: `not_candidate`, `not_installable`, `not_read`,
   * `not_reachable`, `no_view_table`, or `no_window` (a rollup for executions
   * without a window).
   */
  code: string;
  /** The number of plans whose analyzed levels the declaration skips for this code. */
  plans: number;
}

/** What one declaration answers. */
export interface ResourceAnalysisRow {
  /** Declaration reference, `<resources file>#<key>`. */
  ref: string;
  kind: 'rollup' | 'column';
  /** Whether the deployment installs the resource; a disabled one is reported as advice. */
  enabled: boolean;
  /** `file` for an entry of a resources file, `input` for one passed in `resources`. */
  source: 'file' | 'input';
  /** The plans the declaration answers at least one level of, ordered by server time. */
  answered: AnsweredPlan[];
  /** The sums over {@link answered}. */
  answered_totals: AnalyzeCost;
  /** The skip codes of the plans the declaration answers no level of, ordered by plan count. */
  skipped: SkippedPlans[];
}

/**
 * Executions the analysis could not attribute to a declaration:
 *
 * - `no_demand`: the plan has no demand record.
 * - `refused`: a level of the plan has a refused demand.
 *
 * A plan with other levels beside a refused level is analyzed for those
 * levels and also counted here.
 */
export interface NotAnalyzed extends AnalyzeCost {
  reason: 'no_demand' | 'refused';
  plans: number;
}

/**
 * The result of `resource analyze`. Costs are whole-statement costs of each
 * plan's executions: a statement span does not attribute cost to the levels
 * of a statement, so the cost of a plan a declaration answers is an upper
 * bound on what the declaration saves.
 */
export interface ResourceAnalyzeResult {
  /** One row per reported declaration, ordered by answered server time. */
  declarations: ResourceAnalysisRow[];
  /**
   * One entry per page and workflow of the execution rows, ordered by server time.
   * Rows without a consumer appear only under {@link AnsweredPlan.consumers}.
   */
  consumers: ConsumerAnalysis[];
  not_analyzed: NotAnalyzed[];
  /**
   * The number of analyzed plans with a level that reads a placeholder that
   * the window, the bucket width and the route do not bind, such as a page
   * filter value. Such a level is analyzed: the compile decides whether a
   * resource answers it from the expression, so the outcome does not depend
   * on the placeholder's value.
   */
  unbound_placeholder_plans: number;
  /**
   * The number of distinct analyzed levels whose record omits `view_table` or
   * names a frame or table absent from the checkout. Each declaration then
   * compiles over its own view table, which routing may not reach from the
   * level.
   */
  levels_without_view_table: number;
  /** The sums over every execution row of the input. */
  totals: AnalyzeCost;
}

/**
 * One row per reported declaration, answered plan, and consumer of the plan's
 * executions. A declaration that answers no plan has one row with null plan,
 * consumer, and answered-cost fields. The answered-cost rows sum to the
 * declaration's {@link ResourceAnalysisRow.answered_totals}. Skip codes are
 * available only in the JSON result.
 */
export interface ResourceAnalysisFactRow {
  /** Declaration reference, `<resources file>#<key>`. */
  ResourceRef: string;
  /** Entry key in the resources file, such as `alert_level` or `requests/5m`. */
  Name: string;
  /** Workspace path of the resources file, such as `@frames/@noemata/views/db_statements/acceleration.resources.json`. */
  Path: string;
  Kind: ResourceAnalysisRow['kind'];
  /** Whether the declaration is enabled in the analyzed draft. */
  Enabled: boolean;
  Source: ResourceAnalysisRow['source'];
  /** A plan the declaration answers; `null` when the declaration answers no plan. */
  Plan: string | null;
  /** `page` or `workflow`; `null` when no page or workflow ran the execution, or the declaration answers no plan. */
  ConsumerKind: 'page' | 'workflow' | null;
  /** The frame ID of the page that ran the executions; `null` unless {@link ConsumerKind} is `page`. */
  FrameId: string | null;
  /** The ref of the workflow that ran the executions; `null` unless {@link ConsumerKind} is `workflow`. */
  WorkflowRef: string | null;
  /** The consumer's executions of {@link Plan}. */
  Executions: number | null;
  ReadRows: number | null;
  ReadBytes: number | null;
  ServerMs: number | null;
  /** The consumer's executions of every plan in the input ({@link ConsumerAnalysis.totals}). */
  ConsumerExecutions: number | null;
  ConsumerReadBytes: number | null;
  ConsumerServerMs: number | null;
  /** The sums over every execution row of the input ({@link ResourceAnalyzeResult.totals}). */
  TotalExecutions: number;
  TotalReadBytes: number;
  TotalServerMs: number;
}

const texts = ts.array(ts.string());

const planDemandLevelInputSchema: Schema<PlanDemandLevelInput> = ts.def(
  'PlanDemandLevelInput',
  ts.oneOf([
    ts.object(
      {
        table: ts.string(),
        view_table: ts.string(),
        timestamp: ts.string(),
        group_by: texts,
        where: texts,
        aggregates: texts,
        rows: texts,
      },
      {
        required: ['table', 'group_by', 'where', 'aggregates', 'rows'],
        additionalProperties: false,
      },
    ),
    ts.object(
      { table: ts.string(), view_table: ts.string(), refused: ts.string() },
      { required: ['table', 'refused'], additionalProperties: false },
    ),
  ]),
);

/** The schema of a plan demand record body, which the command validates parsed text against. */
export const planDemandRecordInputSchema = ts.exact<PlanDemandRecordInput>()(
  ts.def(
    'PlanDemandRecordInput',
    ts.robject({ plan: ts.string(), levels: ts.array(planDemandLevelInputSchema) }),
  ),
);

const planDemandInputSchema = ts.exact<PlanDemandInput>()(
  ts.def(
    'PlanDemandInput',
    ts.robject({
      plan: ts.string(),
      demand: ts.oneOf([ts.string(), planDemandRecordInputSchema]),
    }),
  ),
);

const count = ts.number({ minimum: 0 });

const planExecutionInputSchema = ts.exact<PlanExecutionInput>()(
  ts.def(
    'PlanExecutionInput',
    ts.object(
      {
        plan: ts.string(),
        bucket_seconds: count,
        window_seconds: count,
        count,
        read_rows: count,
        read_bytes: count,
        server_ms: count,
        frame_id: ts.string(),
        workflow: ts.string(),
      },
      {
        required: [
          'plan',
          'bucket_seconds',
          'window_seconds',
          'count',
          'read_rows',
          'read_bytes',
          'server_ms',
        ],
        additionalProperties: false,
      },
    ),
  ),
);

const resourceDeclarationInputSchema = ts.exact<ResourceDeclarationInput>()(
  ts.def(
    'ResourceAnalyzeDeclarationInput',
    ts.robject({
      ref: ts.string({ minLength: 1 }),
      enabled: ts.boolean(),
      resource: evaluatedKindEntrySchema,
    }),
  ),
);

/** The schema of each {@link ResourceAnalyzeOptions} field. */
export const RESOURCE_ANALYZE_OPTION_FIELDS: {
  [K in keyof ResourceAnalyzeOptions]-?: Schema<Exclude<ResourceAnalyzeOptions[K], undefined>>;
} = {
  demands: ts.array(planDemandInputSchema),
  executions: ts.array(planExecutionInputSchema),
  window: ts.string({ pattern: DURATION_PATTERN }),
  reference_time: ts.number(),
  resource_refs: ts.array(ts.string({ minLength: 1 })),
  resources: ts.array(resourceDeclarationInputSchema),
  include_disabled: ts.boolean(),
  by: ts.string({ enum: ts.enum('declaration', 'consumer') }),
  revision: deploymentRevisionSelectorSchema,
};

const resourceAnalyzeOptionsSchema = ts.exact<ResourceAnalyzeOptions>()(
  ts.object(RESOURCE_ANALYZE_OPTION_FIELDS, { additionalProperties: false }),
);

const costFields = {
  executions: ts.number(),
  read_rows: ts.number(),
  read_bytes: ts.number(),
  server_ms: ts.number(),
};

const analyzeCostSchema = ts.exact<AnalyzeCost>()(ts.def('AnalyzeCost', ts.robject(costFields)));

const analyzeConsumerSchema = ts.exact<AnalyzeConsumer>()(
  ts.def(
    'AnalyzeConsumer',
    ts.taggedUnion([
      ts.robject({ page: ts.robject({ frame_id: ts.string() }) }),
      ts.robject({ workflow: ts.robject({ ref: ts.string() }) }),
    ]),
  ),
);

const consumerCostSchema = ts.exact<ConsumerCost>()(
  ts.def(
    'AnalyzeConsumerCost',
    ts.robject({ consumer: ts.oneOf([analyzeConsumerSchema, ts.null()]), ...costFields }),
  ),
);

const consumerAnalysisSchema = ts.exact<ConsumerAnalysis>()(
  ts.def(
    'ConsumerAnalysis',
    ts.robject({
      consumer: analyzeConsumerSchema,
      totals: analyzeCostSchema,
      declarations: ts.array(ts.robject({ ref: ts.string(), ...costFields })),
    }),
  ),
);

const resourceAnalysisRowSchema = ts.exact<ResourceAnalysisRow>()(
  ts.def(
    'ResourceAnalysisRow',
    ts.robject({
      ref: ts.string(),
      kind: ts.string({ enum: ts.enum('rollup', 'column') }),
      enabled: ts.boolean(),
      source: ts.string({ enum: ts.enum('file', 'input') }),
      answered: ts.array(
        ts.robject({ plan: ts.string(), ...costFields, consumers: ts.array(consumerCostSchema) }),
      ),
      answered_totals: analyzeCostSchema,
      skipped: ts.array(ts.robject({ code: ts.string(), plans: ts.number() })),
    }),
  ),
);

const notAnalyzedSchema = ts.exact<NotAnalyzed>()(
  ts.def(
    'ResourceAnalyzeNotAnalyzed',
    ts.robject({
      reason: ts.string({
        enum: ts.enum('no_demand', 'refused'),
      }),
      plans: ts.number(),
      ...costFields,
    }),
  ),
);

const resourceAnalyzeResultSchema = ts.exact<ResourceAnalyzeResult>()(
  ts.robject({
    declarations: ts.array(resourceAnalysisRowSchema),
    consumers: ts.array(consumerAnalysisSchema),
    not_analyzed: ts.array(notAnalyzedSchema),
    unbound_placeholder_plans: ts.number(),
    levels_without_view_table: ts.number(),
    totals: analyzeCostSchema,
  }),
);

export const RESOURCE_ANALYZE_SPEC: CommandSpec<
  readonly ['resource', 'analyze'],
  ResourceAnalyzeOptions,
  ResourceAnalyzeResult,
  never,
  true
> = {
  name: ['resource', 'analyze'],
  title: 'Analyze resources',
  description:
    'Report which recorded statements the rollup and column declarations answer or would answer, with their costs.',
  help: () =>
    `Usage: noemata resource analyze [--window <duration>] [--resource-ref <ref>]... [--resources <json>] [--no-disabled] [--by declaration|consumer] [--demands <json>] [--query-executions <json>] [--project <path>]

Compiles each level of each plan's demand record (plan_demands in @noemata/views/db_statements) once for each rollup and column declaration, with only that declaration installed, under the bucket width and window length of the plan's executions (statement_costs in @noemata/views/db_statements). Reports, per declaration, the plans it answers with their execution counts, rows and bytes read, and server time, by page and workflow, and the skip codes of the plans it does not answer. Executions without a window are analyzed for stored columns; rollups skip them as no_window. Costs are whole-statement costs, an upper bound on what a declaration saves. Disabled declarations are analyzed as advice unless --no-disabled is given.

Without --demands and --query-executions, the CLI reads both over --window (default 24h) from the project's database.

Options:
  --window <duration>         The period the CLI reads demands and executions over, such as 24h.
  --resource-ref <ref>        A declaration to report, as <resources file>#<key>. Repeatable.
  --resources <json>          Declarations no resources file holds, as a JSON list of { ref, enabled, resource } objects.
  --no-disabled               Leave out disabled declarations.
  --by <declaration|consumer>  List one row per declaration (default), or one row per page and workflow.
  --demands <json>            Demand records, as a JSON list of { plan, demand } objects.
  --query-executions <json>   Executions, as a JSON list of { plan, bucket_seconds, window_seconds, frame_id?, workflow?, count, read_rows, read_bytes, server_ms } objects.`,
  options: resourceAnalyzeOptionsSchema,
  cli: {
    durationFlags: { '--window': 'window' },
    valueFlags: { '--by': 'by' },
    listFlags: { '--resource-ref': 'resource_refs' },
    jsonFlags: {
      '--resources': 'resources',
      '--demands': 'demands',
      '--query-executions': 'executions',
    },
    negatedFlags: { '--no-disabled': 'include_disabled' },
  },
  json: resourceAnalyzeResultSchema,
  arrow: true,
};
