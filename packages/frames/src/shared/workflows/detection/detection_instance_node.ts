import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ComposedEmitValue } from '@noemata/frames-schema/effects/composed_emit.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  DetectionDefinition,
  IdentityChangeDefinition,
  ResolvedDetectionAppears,
  ResolvedDetectionBurnRate,
  ResolvedDetectionChanges,
  ResolvedDetectionDefinition,
  ResolvedDetectionDisappears,
  ResolvedDetectionExtract,
  ResolvedDetectionThreshold,
  ResolvedDetectionValueChange,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import type { QueryAliasedSelectItemNode, QueryBuilder } from '@noemata/sql/query_node.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ParameterizedViewNode } from '../../view/model/parameterized_view_node.ts';
import type { WorkflowDefinitionNode } from '../workflow_definition_node.ts';
import { workflowDetectionStep } from '../workflow_detection_step.ts';
import type { WorkflowInvocationNode } from '../workflow_invocation_node.ts';
import { SET_STEP_STATE_TYPE, type SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import {
  markNodeQueryRun,
  markNodeQueryStep,
  NODE_QUERY_TYPE,
  nodeQueryExpression,
  type BoundStatement,
  type NodeQueryRun,
  type NodeQueryStep,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { markStatement } from '../../db/instance_statement.ts';
import type { WorkflowFrame } from '../../effects/trigger_context.ts';
import {
  detectionEmits,
  markDetectionEmits,
  type DetectionEmits,
} from './detection_emit_projection.ts';
import { DetectionEmitProps } from './detection_emit_props.ts';
import {
  detectionEmitSource,
  markDetectionEmitSource,
  type DetectionEmitSource,
} from './detection_emit_source.ts';
import {
  BurnRateDetectionNode,
  ChangesDetectionNode,
  detectionParts,
  expectNode,
  ExtractDetectionNode,
  IdentityDetectionNode,
  ThresholdDetectionNode,
  ValueChangeDetectionNode,
  type DetectionNode,
} from './detection_node.ts';
import { applyDetectionRuntimeSettings, type DetectionKind } from './detection_runtime_settings.ts';
import { resolvedDetectionBase, type ObservedRoute } from './observed_route.ts';
import { viewAggregateScalars } from './view_aggregate_scalars.ts';
import {
  ALERT_TYPE,
  alertOutputStaging,
  markAlertStageProps,
  type AlertStageProps,
} from './alert_compiler.ts';
import { AlertMachine, type AlertMachineInput } from './alert_machine.ts';
import { AlertStateStaging } from './alert_state_staging.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import type { AlertGroupsNode } from './alert_groups_node.ts';
import { TableStateStaging } from './table_state_staging.ts';
import {
  alertMetricEmitProps,
  markAlertRecordProps,
  type AlertMetricNodeProps,
  type AlertRecordProps,
} from './alert_record_emit.ts';
import {
  ALERT_RECORD_TYPE,
  alertMetrics,
  alertStages,
  type AlertDecoration,
} from './alert_stages.ts';
import type { AlertRetireReason } from './alert_config.ts';
import { expectAlertLevels, type AlertLevelsNode } from './alert_levels_node.ts';
import {
  detectionNodeSourceValues,
  projectionNames,
  projectionSelect,
  type DetectionSourceValues,
} from './detection_source_values.ts';
import { namedSelectItem } from './detection_query.ts';
import { prepareDetectionEmit } from './prepare_detection_emit.ts';
import { extractEmitProps } from './prepare_extract_emit.ts';
import { resolveDetectionEmits, type ResolvedDetectionEmits } from './resolve_alert_emit.ts';
import type { DetectionGroupIdentity } from './detection_record.ts';
import {
  THRESHOLD_VALUE_COLUMN,
  thresholdConditions,
  thresholdEvaluation,
  thresholdColumns,
  thresholdFlagSource,
  thresholdItems,
  type ThresholdLevels,
} from './threshold_evaluation.ts';
import { extractEvaluation } from './extract_evaluation.ts';
import {
  CHANGES_TYPE,
  changesStateStaging,
  markChangesNodeProps,
  type ChangesNodeProps,
} from './changes_compiler.ts';
import {
  CHANGES_COLUMNS,
  changesSeries,
  changesSeriesRun,
  type ChangesGrid,
  type ChangesSeriesStatements,
} from './changes_evaluation.ts';
import {
  changesCursorsRun,
  changesFindingStatements,
  changesUnrecordedRun,
  markChangesFindingStatements,
  type ChangesCursorsBinding,
  type ChangesFindingStatements,
  type ChangesTolerance,
  type ChangesUnrecordedBinding,
} from './changes_query.ts';
import {
  IDENTITY_COLUMNS,
  predicateConditions,
  predicateFlagsRun,
  sightingsQuery,
} from './identity_evaluation.ts';
import {
  markSeenNodeProps,
  SEEN_TYPE,
  seenStateStaging,
  type SeenNodeProps,
} from './seen_compiler.ts';
import {
  identityOutputRun,
  seenAdvanceColumns,
  seenAdvanceRun,
  seenAdvanceStatement,
  seenSeedColumns,
  seenSeedRun,
  type SeenAdvanceBinding,
  type SeenGateThresholds,
  type SeenSeedBinding,
  type SeenStatements,
} from './seen_query.ts';
import {
  markValueChangeNodeProps,
  VALUE_CHANGE_TYPE,
  valueChangeObservations,
  valueChangeOutputRun,
  type ValueChangeNodeProps,
} from './value_change_compiler.ts';
import {
  VALUE_CHANGE_COLUMNS,
  VALUE_CHANGE_STATE_KEY,
  valueChangeOutputColumns,
  valueChangeStateColumns,
} from './value_change_state.ts';
import { BURN_RATE_COLUMNS, BURN_RATE_SYNTHESIZED_COLUMNS } from './burn_rate_columns.ts';
import { burnRateQuery, burnRateRun, burnRateSLIStatement } from './burn_rate_query.ts';
import {
  burnRateAlertParts,
  markBurnRateParts,
  markChangesParts,
  markExtractParts,
  markIdentityParts,
  markSeenParts,
  markThresholdParts,
  thresholdParts,
  type BurnRateParts,
  type ChangesParts,
  type DetectionParts,
  type ExtractParts,
  type IdentityParts,
  type SeenParts,
  type ThresholdParts,
} from './detection_parts.ts';
import { resolveBurnRateSLI } from './burn_rate_sli.ts';
import { BURN_RATE_EVALUATION_TYPE } from './burn_rate_evaluation_compiler.ts';

/** The host and dialect inputs of a detection's instance nodes. */
export interface DetectionHost {
  readonly dialect: QueryDialect;
  /**
   * The parameterized view of the workflow's host frame, or the empty view for a workflow
   * without one.
   */
  readonly view: ParameterizedViewNode;
  /** The route the records name and the stored alert state records, resolved against the host. */
  readonly observedRoute: ObservedRoute | null;
  /** The index of the detect step in the workflow, which the alert event ids hash. */
  readonly stepIndex: number;
}

/** The values a {@link DetectionInstanceNode} is built from. `P` is the type of the parts of the kind. */
export interface DetectionInstanceBody<
  N extends DetectionNode = DetectionNode,
  D extends ResolvedDetectionDefinition = ResolvedDetectionDefinition,
  P = unknown,
> extends DetectionHost {
  readonly node: N;
  /** The detection with its runtime settings applied. */
  readonly detection: D;
  /**
   * Whether the detect step keeps the instance node across runs: the node a
   * {@link DetectionStepNode} builds when it is constructed. The statements
   * of a kept node that its runs plan, such as its evaluation, its alert
   * transitions and its emit projections, are instance statements
   * (`InstanceStatement`), which keep their compiles. A node that a run
   * builds with the settings it resolved keeps none.
   */
  readonly kept: boolean;
  /**
   * The builders of the workflow whose detect step the node runs
   * (`WorkflowDefinitionNode.build` or `WorkflowInvocationNode.build`). A
   * node that a run builds uses them too, so a run whose settings repeat
   * reads the nodes of the run before it.
   */
  readonly build: QueryBuilder;
  /** The parts the document and the resolved settings fix ({@link DetectionParts}). */
  readonly parts: P;
}

/**
 * Passes the view and the detection node of `body` to `mark`. The caller
 * passes the parts. The dialect and the builders hold no node of a store,
 * the observed route holds strings, and the resolved detection is authored
 * data.
 */
function markInstanceBody(
  {
    view,
    node,
  }: MarkedFields<
    Omit<DetectionInstanceBody, 'parts'>,
    {
      dialect: 'skip';
      view: 'mark';
      observedRoute: 'skip';
      stepIndex: 'skip';
      node: 'mark';
      detection: 'skip';
      kept: 'skip';
      build: 'skip';
    }
  >,
  mark: InternedMark,
): void {
  mark.node(view);
  mark.node(node);
}

/** The aggregate scalars of the view table that the detection of `body` reads; see {@link viewAggregateScalars}. */
function instanceAggregateScalars(
  body: Pick<DetectionInstanceBody, 'view' | 'detection'>,
): readonly string[] {
  return viewAggregateScalars(body.view, resolvedDetectionBase(body.detection).from);
}

/** What every kind's instance node hands {@link DetectionInstanceNode} when it is constructed. */
interface DetectionOutput {
  readonly kind: DetectionKind;
  readonly alerting: boolean;
  readonly requiresCollector: boolean;
  readonly emits: DetectionEmits | null;
  readonly emitSource: DetectionEmitSource;
}

/** Passes the emits and the emit source of `output` to `mark`. The kind is a string. */
function markDetectionOutput(
  {
    emits,
    emitSource,
  }: MarkedFields<
    DetectionOutput,
    {
      kind: 'skip';
      alerting: 'skip';
      requiresCollector: 'skip';
      emits: 'mark';
      emitSource: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  if (emits !== null) {
    markDetectionEmits(emits, mark);
  }
  markDetectionEmitSource(emitSource, mark);
}

/**
 * A detection with resolved settings on a host under a dialect: the
 * statements and emits one detect step runs. The node's members are built
 * when it is constructed.
 */
export abstract class DetectionInstanceNode<
  N extends DetectionNode = DetectionNode,
  D extends ResolvedDetectionDefinition = ResolvedDetectionDefinition,
  P = unknown,
> extends QueryObjectNode<'detection_instance', DetectionInstanceBody<N, D, P>> {
  readonly #output: DetectionOutput;

  protected constructor(body: DetectionInstanceBody<N, D, P>, output: DetectionOutput) {
    super('detection_instance', body);
    this.#output = output;
  }

  /**
   * Passes the detection node, the view and the output to `mark`, and the
   * parts of a node that a run built ({@link markParts}). The parts of a
   * kept node are those of its workflow's definition node or invocation,
   * which the detect step passes (`markDetection`). A subclass passes its
   * statements and stages too.
   */
  override markInterned(mark: InternedMark): void {
    markInstanceBody(this.body, mark);
    if (!this.body.kept) {
      this.markParts(this.body.parts, mark);
    }
    markDetectionOutput(this.#output, mark);
  }

  /** Passes `parts`, the parts of the kind, to `mark`. */
  protected abstract markParts(parts: P, mark: InternedMark): void;

  get detectionKind(): DetectionKind {
    return this.#output.kind;
  }

  /** Whether the detection advances alert state. */
  get alerting(): boolean {
    return this.#output.alerting;
  }

  /** Whether the detection delivers telemetry records. */
  get requiresCollector(): boolean {
    return this.#output.requiresCollector;
  }

  /** The settled emits over the evaluated table, or `null` when the detection emits none. */
  get emits(): DetectionEmits | null {
    return this.#output.emits;
  }

  /** The emit source over the evaluated table without the alert columns, which `then` branches read. */
  get emitSource(): DetectionEmitSource {
    return this.#output.emitSource;
  }

  /** The label of the step's evaluation. */
  get label(): string {
    return `detect:${this.detectionKind}`;
  }

  /**
   * The evaluation pipeline of one occurrence, whose readings are bounded by
   * `lookbackLimitMs` (`WorkflowRunContextValue.lookbackLimitMs`).
   */
  abstract stages(lookbackLimitMs: number | null): Expression;

  static is(value: unknown): value is DetectionInstanceNode {
    return value instanceof DetectionInstanceNode;
  }
}

type ThresholdBody = DetectionInstanceBody<
  ThresholdDetectionNode,
  { threshold: ResolvedDetectionThreshold },
  ThresholdParts
>;
type ExtractBody = DetectionInstanceBody<
  ExtractDetectionNode,
  { extract: ResolvedDetectionExtract },
  ExtractParts
>;
type ChangesBody = DetectionInstanceBody<
  ChangesDetectionNode,
  { changes: ResolvedDetectionChanges },
  ChangesParts
>;
type SeenBody = DetectionInstanceBody<
  IdentityDetectionNode,
  { appears: ResolvedDetectionAppears } | { disappears: ResolvedDetectionDisappears },
  SeenParts
>;
type ValueChangeBody = DetectionInstanceBody<
  ValueChangeDetectionNode,
  { value_change: ResolvedDetectionValueChange },
  IdentityParts
>;
type BurnRateBody = DetectionInstanceBody<
  BurnRateDetectionNode,
  { burn_rate: ResolvedDetectionBurnRate },
  BurnRateParts
>;

const PIPELINE_TYPE: string = '@expr/pipeline';
const STAGING_TYPE: string = SET_STEP_STATE_TYPE;

/** `steps` as one `@expr/pipeline`. */
function pipeline(steps: readonly unknown[]): Expression {
  return { [PIPELINE_TYPE]: steps } as Expression;
}

/**
 * Passes what `stage` holds to `mark`: one stage that a detection instance
 * builds, or a pipeline of them. The props of each stage type have a typed
 * mark. `passed` is the run of the instance node that its node query stage
 * holds and that the caller passed to the mark with its typed arguments, or
 * `null`; the stage of that run is not passed again. The selectors of a
 * staging stage read the value of a run and capture no query node, so the
 * mark does not receive them. The mark walks the props of any other
 * expression type.
 */
function markStage(stage: object, mark: InternedMark, passed: NodeQueryStep | null): void {
  const expression = stage as Readonly<Record<string, unknown>>;
  for (const type in expression) {
    const props = expression[type];
    switch (type) {
      case PIPELINE_TYPE:
        markStages(props as readonly object[], mark, passed);
        break;
      case NODE_QUERY_TYPE:
        if (props !== passed) {
          markNodeQueryStep(props as NodeQueryStep, mark);
        }
        break;
      case ALERT_TYPE:
        markAlertStageProps(props as AlertStageProps, mark);
        break;
      case ALERT_RECORD_TYPE:
        markAlertRecordProps(props as AlertRecordProps, mark);
        break;
      case CHANGES_TYPE:
        markChangesNodeProps(props as ChangesNodeProps, mark);
        break;
      case SEEN_TYPE:
        markSeenNodeProps(props as SeenNodeProps, mark);
        break;
      case VALUE_CHANGE_TYPE:
        markValueChangeNodeProps(props as ValueChangeNodeProps, mark);
        break;
      case STAGING_TYPE:
        break;
      default:
        mark.value(props);
    }
  }
}

/** {@link markStage} of each of `stages`. */
function markStages(
  stages: readonly unknown[],
  mark: InternedMark,
  passed: NodeQueryStep | null,
): void {
  for (const stage of stages) {
    markStage(stage as object, mark, passed);
  }
}

/**
 * The alert of an alerting detection: what its machine is built from apart
 * from the run kind and the step, and how its records decorate the
 * machine's rows. A detection's instance node and a retirement run build
 * their machines from it.
 */
export interface DetectionAlert {
  readonly machine: Omit<AlertMachineInput, 'retire' | 'stepIndex' | 'kept'>;
  readonly decoration: AlertDecoration;
}

/** The decoration of the alert records of a detection of `kind` with `source`'s values. */
function alertDecoration(
  options: {
    kind: DetectionKind;
    persistent: boolean;
    identity: DetectionGroupIdentity;
    observedRoute: ObservedRoute | null;
    definition: AlertStateDefinition<unknown>;
    change?: IdentityChangeDefinition;
    time?: ComposedEmitValue;
  },
  source: DetectionSourceValues,
): AlertDecoration {
  const { kind, identity, observedRoute } = options;
  return {
    site: { kind, identity, observedRoute },
    persistent: options.persistent,
    body: source.body ?? options.definition.body ?? null,
    attributes: source.attributes ?? null,
    resourceAttributes: source.resource_attributes ?? null,
    recommend: source.recommend ?? null,
    change: options.change ?? null,
    time: options.time ?? null,
  };
}

/** The machine and stages of an alerting detection's instance node. */
interface InstanceAlert {
  readonly machine: AlertMachine;
  /** The machine's group dimensions, whose key item the evaluation selects. */
  readonly groups: AlertGroupsNode;
  /** The `@expr/alert` and `@expr/alert_record` stages. */
  readonly stages: readonly unknown[];
  /** The alert metrics of a detection whose settled emits read the machine's output. */
  readonly metrics: AlertMetricNodeProps | null;
}

/**
 * The machine of `alert` at the step index of `body` and its stages over
 * `emits`. With `metrics: 'settled'` the caller emits the alert metrics with
 * its settled output; with `'records'` the record stage emits them.
 */
function instanceAlert(
  build: QueryBuilder,
  alert: DetectionAlert,
  emits: ResolvedDetectionEmits,
  body: Pick<DetectionInstanceBody, 'stepIndex' | 'kept'>,
  metrics: 'settled' | 'records',
): InstanceAlert {
  const { decoration } = alert;
  const machine = new AlertMachine(build, {
    ...alert.machine,
    retire: null,
    stepIndex: body.stepIndex,
    kept: body.kept,
  });
  return {
    machine,
    groups: alert.machine.groups,
    stages: alertStages(build, machine, emits, decoration, {
      persistState: decoration.persistent,
      metrics,
      workflowFrame: null,
    }),
    metrics:
      metrics === 'records' || emits.alertMetricEmit === null
        ? null
        : alertMetrics(emits.alertMetricEmit, decoration),
  };
}

/**
 * The alert stages of a retirement run of `alert` at `stepIndex`: each
 * firing instance retires with `reason`, and the records name
 * `workflowFrame`.
 */
export function retirementStages(
  build: QueryBuilder,
  alert: DetectionAlert,
  emits: ResolvedDetectionEmits,
  options: { stepIndex: number; reason: AlertRetireReason; workflowFrame: WorkflowFrame | null },
): unknown[] {
  const machine = new AlertMachine(build, {
    ...alert.machine,
    retire: options.reason,
    stepIndex: options.stepIndex,
    kept: false,
  });
  return alertStages(build, machine, emits, alert.decoration, {
    persistState: false,
    metrics: 'records',
    workflowFrame: options.workflowFrame,
  });
}

/**
 * The settled emits of a detection over its evaluated table with the
 * columns `columns`: the alert metrics `metrics` of a detection that emits
 * them with its output, then the detector output of `emits`. `kept` is
 * {@link DetectionInstanceBody.kept}.
 */
function settledEmits(
  build: QueryBuilder,
  options: {
    kind: DetectionKind;
    kept: boolean;
    alerting: boolean;
    columns: readonly string[] | null;
    emits: ResolvedDetectionEmits;
    metrics: AlertMetricNodeProps | null;
    source: DetectionSourceValues;
    identity: DetectionGroupIdentity;
    observedRoute: ObservedRoute | null;
    change?: IdentityChangeDefinition;
    time?: ComposedEmitValue;
  },
): DetectionEmits | null {
  const { kind, alerting, metrics, identity, observedRoute, change, time } = options;
  const { settledEmit } = options.emits;
  if (metrics === null && settledEmit.length === 0) {
    return null;
  }
  const metricProps =
    metrics === null
      ? null
      : alertMetricEmitProps(build, metrics, { kind, identity, observedRoute });
  return detectionEmits(
    build,
    detectionEmitSource(build, kind, alerting, options.columns),
    new DetectionEmitProps(
      [metricProps, settledEmit, options.source, identity, change, time],
      (columns) => [
        ...(metricProps === null ? [] : metricProps.over(columns)),
        ...settledEmit.map((emit) =>
          prepareDetectionEmit(build, {
            kind,
            detection: options.source,
            alerting,
            emit,
            detectorMetrics: true,
            columns,
            identity,
            observedRoute,
            ...(change !== undefined && { change }),
            ...(time !== undefined && { time }),
          }),
        ),
      ],
    ),
    options.kept,
  );
}

/** The source values of a threshold node under `dialect`. */
function thresholdSourceValues(
  build: QueryBuilder,
  node: ThresholdDetectionNode,
  dialect: QueryDialect,
  aggregateScalars: readonly string[],
): DetectionSourceValues {
  return detectionNodeSourceValues(
    build,
    node,
    { aggregateScalars, outputColumns: THRESHOLD_OUTPUT_COLUMNS, projectable: true },
    dialect,
  );
}

/**
 * The alert of a threshold's resolved alert `definition` with the level
 * flags `levels`, whose evaluation selects the columns `columns`
 * ({@link thresholdColumns}). Throws a `TypeError` for an alert without
 * level flags.
 */
function thresholdAlert(
  definition: NonNullable<ResolvedDetectionThreshold['alert']>,
  levels: ThresholdLevels | null,
  node: ThresholdDetectionNode,
  source: DetectionSourceValues,
  columns: readonly string[],
  observedRoute: ObservedRoute | null,
): DetectionAlert {
  if (levels === null) {
    throw new TypeError('A threshold alert requires the level flags of its parts.');
  }
  return {
    machine: {
      definition,
      groups: node.groupBy.alert,
      carriedColumns: projectionNames(source.projections, 'carried'),
      evaluationColumns: columns,
      valueColumn: THRESHOLD_VALUE_COLUMN,
      conditions: thresholdConditions(definition),
      flags: thresholdFlagSource(levels),
    },
    decoration: alertDecoration(
      {
        kind: 'threshold',
        persistent: true,
        identity: node.groupBy.identity,
        observedRoute,
        definition,
      },
      source,
    ),
  };
}

/** The alert and emits of a stored threshold detection, which a retirement run lowers. */
export function thresholdRetainedAlert(
  build: QueryBuilder,
  detection: ResolvedDetectionThreshold,
  node: ThresholdDetectionNode,
  dialect: QueryDialect,
  observedRoute: ObservedRoute | null,
  aggregateScalars: readonly string[],
): { alert: DetectionAlert; emits: ResolvedDetectionEmits } | null {
  const definition = detection.alert;
  if (definition === undefined) {
    return null;
  }
  const source = thresholdSourceValues(build, node, dialect, aggregateScalars);
  const { levels, emits } = thresholdParts(build, detection, node);
  const columns = thresholdColumns(node, projectionSelect(source.projections), levels);
  return {
    alert: thresholdAlert(definition, levels, node, source, columns, observedRoute),
    emits,
  };
}

/**
 * A threshold detection on a host: the grouped reading with its source
 * projections and the flags of its level comparators, and the alert stages.
 */
export class ThresholdInstanceNode extends DetectionInstanceNode<
  ThresholdBody['node'],
  ThresholdBody['detection'],
  ThresholdParts
> {
  /** The grouped reading over the authored source, whose argument is its bound statement. */
  readonly #evaluation: NodeQueryRun<BoundStatement>;
  readonly #stages: Expression;

  constructor(body: ThresholdBody) {
    const { build } = body;
    const { node, dialect, observedRoute } = body;
    const definition = body.detection.threshold.alert;
    const { levels, emits, limit } = body.parts;
    const aggregateScalars = instanceAggregateScalars(body);
    const source = thresholdSourceValues(build, node, dialect, aggregateScalars);
    const projections = projectionSelect(source.projections);
    const items = thresholdItems(build, node, projections, levels);
    const evaluationColumns = thresholdColumns(node, projections, levels);
    const alert =
      definition === undefined
        ? null
        : instanceAlert(
            build,
            thresholdAlert(definition, levels, node, source, evaluationColumns, observedRoute),
            emits,
            body,
            'settled',
          );
    const columns = alert === null ? evaluationColumns : alert.machine.outputColumns;
    super(body, {
      kind: 'threshold',
      alerting: alert !== null,
      requiresCollector: emits.requiresCollector,
      emitSource: detectionEmitSource(build, 'threshold', false, columns),
      emits: settledEmits(build, {
        kind: 'threshold',
        kept: body.kept,
        alerting: alert !== null,
        columns,
        emits,
        metrics: alert?.metrics ?? null,
        source,
        identity: node.groupBy.identity,
        observedRoute,
      }),
    });
    const { run } = thresholdEvaluation(build, node, items, limit, dialect, body.kept);
    this.#evaluation = run;
    const evaluation = nodeQueryExpression(run);
    this.#stages =
      alert === null
        ? evaluation
        : pipeline([
            evaluation,
            ...alert.stages,
            {
              [STAGING_TYPE]: new AlertStateStaging(
                body.detection,
                observedRoute,
                aggregateScalars,
              ),
            },
          ]);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    markNodeQueryRun(this.#evaluation, mark, markStatement);
    markStage(this.#stages, mark, this.#evaluation);
  }

  protected markParts(parts: ThresholdParts, mark: InternedMark): void {
    markThresholdParts(parts, mark);
  }

  stages(): Expression {
    return this.#stages;
  }
}

/**
 * The columns of an extract's selected rows, or `null` when they come from
 * data: a select of `*`, or an unaliased expression the database names.
 */
function extractColumns(node: ExtractDetectionNode): readonly string[] | null {
  const names = node.clauses.items.elements.map(namedSelectItem);
  return names.every((name) => name !== null) ? names : null;
}

/** An extract detection on a host: the selected source rows. */
export class ExtractInstanceNode extends DetectionInstanceNode<
  ExtractBody['node'],
  ExtractBody['detection'],
  ExtractParts
> {
  /** The selected rows over the authored source, whose argument is its bound statement. */
  readonly #evaluation: NodeQueryRun<BoundStatement>;
  /** The `@expr/node_query` stage of {@link #evaluation}. */
  readonly #stage: Expression;

  constructor(body: ExtractBody) {
    const { build } = body;
    const { node, observedRoute } = body;
    const detection = body.detection.extract;
    const { emit, limit } = body.parts;
    const emitSource = detectionEmitSource(build, 'extract', false, extractColumns(node));
    super(body, {
      kind: 'extract',
      alerting: false,
      requiresCollector: emit !== null,
      emitSource,
      emits:
        emit === null
          ? null
          : detectionEmits(
              build,
              emitSource,
              extractEmitProps(build, { detection, emit, observedRoute }),
              body.kept,
            ),
    });
    const { run } = extractEvaluation(build, node, limit, body.dialect, body.kept);
    this.#evaluation = run;
    this.#stage = nodeQueryExpression(run);
  }

  /** Marks the evaluation run and its statement. `#stage` is the stage that holds the run. */
  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    markNodeQueryRun(this.#evaluation, mark, markStatement);
  }

  protected markParts(parts: ExtractParts, mark: InternedMark): void {
    markExtractParts(parts, mark);
  }

  stages(): Expression {
    return this.#stage;
  }
}

/**
 * `head`, then the flags of `levels` and the key of `alert`'s groups over
 * `flagged`, and `alert`'s stages with `staging`, as one pipeline; `head`
 * alone without an alert. `kept` is {@link DetectionInstanceBody.kept}.
 */
function classifiedStages(
  build: QueryBuilder,
  kept: boolean,
  head: readonly unknown[],
  classify: {
    levels: AlertLevelsNode;
    flagged: readonly string[];
    alert: InstanceAlert;
    staging: SetStepStateProps;
  } | null,
): Expression {
  return pipeline(
    classify === null
      ? head
      : [
          ...head,
          nodeQueryExpression(
            predicateFlagsRun(
              build,
              classify.levels,
              classify.alert.groups,
              classify.flagged,
              kept,
            ),
          ),
          ...classify.alert.stages,
          { [STAGING_TYPE]: classify.staging },
        ],
  );
}

/** The source values of a changes node under `dialect`. */
function changesSourceValues(
  build: QueryBuilder,
  node: ChangesDetectionNode,
  dialect: QueryDialect,
  aggregateScalars: readonly string[],
): DetectionSourceValues {
  return detectionNodeSourceValues(
    build,
    node,
    { aggregateScalars, outputColumns: CHANGES_OUTPUT_COLUMNS, projectable: false },
    dialect,
  );
}

/**
 * A changes detection on a host: the bucket series over the source, the
 * confirmed findings and their cursors, and the classification of each
 * finding once by the predicates of its resolved `alert`.
 */
export class ChangesInstanceNode
  extends DetectionInstanceNode<ChangesBody['node'], ChangesBody['detection'], ChangesParts>
  implements ChangesSeriesStatements
{
  /** The bucket series, which each occurrence runs at its grid's bucket width. */
  readonly #series: NodeQueryRun<BoundStatement>;
  /** The unrecorded findings and cursors statements, which every occurrence runs. */
  readonly #findings: ChangesFindingStatements;
  /** The definition's densify after the series ({@link ChangesParts.densify}). */
  readonly #densify: Expression;
  readonly #stages: Expression;

  constructor(body: ChangesBody) {
    const { build } = body;
    const { node, dialect, observedRoute } = body;
    const detection = body.detection.changes;
    const { emits, flagged, densify, alert: alertParts } = body.parts;
    const source = changesSourceValues(build, node, dialect, instanceAggregateScalars(body));
    const change = { of: { literal: detection.value } };
    const time = CHANGES_TIME;
    let classify: Parameters<typeof classifiedStages>[3] = null;
    let alert: InstanceAlert | null = null;
    if (alertParts !== null) {
      const { definition, levels } = alertParts;
      alert = instanceAlert(
        build,
        {
          machine: {
            definition,
            groups: node.alertGroups,
            carriedColumns: [],
            evaluationColumns: [...flagged, ...levels.flagColumns, ALERT_KEY_COLUMN],
            valueColumn: CHANGES_COLUMNS.magnitude,
            conditions: predicateConditions(definition),
            flags: 'evaluation',
          },
          decoration: alertDecoration(
            {
              kind: 'changes',
              persistent: false,
              identity: node.groupBy.identity,
              observedRoute,
              definition,
              change,
              time,
            },
            source,
          ),
        },
        emits,
        body,
        'records',
      );
      classify = { levels, flagged, alert, staging: alertOutputStaging() };
    }
    const columns = alert === null ? flagged : alert.machine.outputColumns;
    super(body, {
      kind: 'changes',
      alerting: alert !== null,
      requiresCollector: emits.requiresCollector,
      emitSource: detectionEmitSource(build, 'changes', false, columns),
      emits: settledEmits(build, {
        kind: 'changes',
        kept: body.kept,
        alerting: alert !== null,
        columns,
        emits,
        metrics: null,
        source,
        identity: node.groupBy.identity,
        observedRoute,
        change,
        time,
      }),
    });
    this.#series = changesSeries(build, node, node.source.relation(dialect, build), body.kept);
    this.#findings = changesFindingStatements(build, node.findings, body.kept);
    this.#densify = densify;
    this.#stages = classifiedStages(
      build,
      body.kept,
      [
        { [CHANGES_TYPE]: { detection, statements: this } satisfies ChangesNodeProps },
        { [STAGING_TYPE]: changesStateStaging() },
      ],
      classify,
    );
  }

  /**
   * Passes the series, the finding statements and the stages to `mark`.
   * `#densify` is a part, which the definition of a kept node or
   * {@link markParts} passes.
   */
  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    markNodeQueryRun(this.#series, mark, markStatement);
    markChangesFindingStatements(this.#findings, mark);
    markStage(this.#stages, mark, null);
  }

  protected markParts(parts: ChangesParts, mark: InternedMark): void {
    markChangesParts(parts, mark);
  }

  /** The series query at `grid`'s bucket width. */
  series(grid: ChangesGrid): NodeQueryRun<BoundStatement> {
    return changesSeriesRun(this.#series, grid);
  }

  steps(grid: ChangesGrid): Expression[] {
    return [nodeQueryExpression(this.series(grid)), this.#densify];
  }

  unrecorded(
    annotated: AbstractExpression,
    carried: AbstractExpression,
    tolerance: ChangesTolerance,
  ): NodeQueryRun<ChangesUnrecordedBinding> {
    return changesUnrecordedRun(this.#findings.unrecorded, annotated, carried, tolerance);
  }

  cursors(
    unrecorded: AbstractExpression,
    carried: AbstractExpression,
    windowStartMs: number,
  ): NodeQueryRun<ChangesCursorsBinding> {
    return changesCursorsRun(this.#findings.cursors, unrecorded, carried, windowStartMs);
  }

  stages(): Expression {
    return this.#stages;
  }
}

/** The identity variants. */
type IdentityVariant = 'appears' | 'disappears' | 'value_change';

/** The resolved detection of an identity variant. */
type IdentityDetection =
  ResolvedDetectionAppears | ResolvedDetectionDisappears | ResolvedDetectionValueChange;

/** The columns each variant computes beside the group dimensions and the projections. */
const IDENTITY_OUTPUT_COLUMNS: Readonly<Record<IdentityVariant, readonly string[]>> = {
  appears: Object.freeze([IDENTITY_COLUMNS.firstSeen, IDENTITY_COLUMNS.lastSeen]),
  disappears: Object.freeze([IDENTITY_COLUMNS.misses, IDENTITY_COLUMNS.lastSeenAt]),
  value_change: Object.freeze(Object.values(VALUE_CHANGE_COLUMNS)),
};

/** The record time of an appearance: its first sighting. */
const APPEARS_TIME: ComposedEmitValue = Object.freeze({ identifier: IDENTITY_COLUMNS.firstSeen });

/** The record time of a changes finding: its boundary. */
const CHANGES_TIME: ComposedEmitValue = Object.freeze({ identifier: CHANGES_COLUMNS.boundary });

/** The output columns of a changes detection. */
const CHANGES_OUTPUT_COLUMNS: readonly string[] = Object.freeze(Object.values(CHANGES_COLUMNS));

/** The output columns of a burn-rate detection. */
const BURN_RATE_OUTPUT_COLUMNS: readonly string[] = Object.freeze(Object.values(BURN_RATE_COLUMNS));

/** The output columns of a threshold detection. */
const THRESHOLD_OUTPUT_COLUMNS: readonly string[] = Object.freeze([THRESHOLD_VALUE_COLUMN]);

/** The source values of an identity node under `dialect`. */
function identitySourceValues(
  build: QueryBuilder,
  node: DetectionNode,
  variant: IdentityVariant,
  dialect: QueryDialect,
  aggregateScalars: readonly string[],
): DetectionSourceValues {
  return detectionNodeSourceValues(
    build,
    node,
    { aggregateScalars, outputColumns: IDENTITY_OUTPUT_COLUMNS[variant], projectable: true },
    dialect,
  );
}

/**
 * The columns of an identity detection's output rows, which the
 * classification flags query passes through: the group dimensions, the
 * projections, and the variant's output columns. A value change's rows have
 * the columns of its state step's table.
 */
function identityFlaggedColumns(
  node: DetectionNode,
  variant: IdentityVariant,
  source: DetectionSourceValues,
): string[] {
  if (variant === 'value_change') {
    return valueChangeOutputColumns(
      [...node.groupBy.names, ...projectionNames(source.projections, 'carried')],
      source.projections
        .filter((projection) => !projection.carried)
        .map((projection) => projection.name),
    );
  }
  return [
    ...node.groupBy.names,
    ...projectionNames(source.projections),
    ...IDENTITY_OUTPUT_COLUMNS[variant],
  ];
}

/** The `change` of a variant's records: the watched value, or the group dimensions. */
function identityChange(
  detection: IdentityDetection,
  node: DetectionNode,
): IdentityChangeDefinition {
  return {
    of: { literal: 'value' in detection ? detection.value : node.groupBy.names.join('/') },
    ...detection.change,
  };
}

/** The record time of a variant: an appearance's first sighting, else the detector's finding time. */
function identityTime(variant: IdentityVariant): ComposedEmitValue | undefined {
  return variant === 'appears' ? APPEARS_TIME : undefined;
}

/**
 * The alert of an identity variant's resolved `alert`, whose records carry
 * `change` ({@link identityChange}). Appears and value_change alerts are
 * one-shot; disappears retains alert state.
 */
function identityAlert(
  variant: IdentityVariant,
  change: IdentityChangeDefinition,
  alert: NonNullable<IdentityDetection['alert']>,
  node: DetectionNode,
  source: DetectionSourceValues,
  levels: AlertLevelsNode,
  observedRoute: ObservedRoute | null,
): DetectionAlert {
  const oneShot = variant !== 'disappears';
  const definition = oneShot ? { ...alert, for: 1, no_data: 'resolve' as const } : alert;
  const time = identityTime(variant);
  return {
    machine: {
      definition,
      groups: node.groupBy.alert,
      carriedColumns: projectionNames(source.projections, 'carried'),
      evaluationColumns: [
        ...identityFlaggedColumns(node, variant, source),
        ...levels.flagColumns,
        ALERT_KEY_COLUMN,
      ],
      valueColumn: oneShot ? null : IDENTITY_COLUMNS.misses,
      conditions: predicateConditions(alert),
      flags: 'evaluation',
    },
    decoration: alertDecoration(
      {
        kind: variant,
        persistent: !oneShot,
        identity: node.groupBy.identity,
        observedRoute,
        definition,
        change,
        ...(time !== undefined && { time }),
      },
      source,
    ),
  };
}

/** The alert and emits of a stored disappears detection, which a retirement run lowers. */
export function disappearsRetainedAlert(
  build: QueryBuilder,
  detection: ResolvedDetectionDisappears,
  node: IdentityDetectionNode,
  dialect: QueryDialect,
  observedRoute: ObservedRoute | null,
  aggregateScalars: readonly string[],
): { alert: DetectionAlert; emits: ResolvedDetectionEmits } | null {
  const { alert } = detection;
  if (alert === undefined) {
    return null;
  }
  const source = identitySourceValues(build, node, 'disappears', dialect, aggregateScalars);
  return {
    alert: identityAlert(
      'disappears',
      identityChange(detection, node),
      alert,
      node,
      source,
      expectAlertLevels(node.alert),
      observedRoute,
    ),
    emits: resolveDetectionEmits(build, {
      kind: 'disappears',
      alert,
      detectionEmit: detection.emit,
    }),
  };
}

/**
 * The classified output of an identity detection: its alert's machine and
 * stages, its settled emits, and the classification of its stages.
 */
function identityOutput(
  build: QueryBuilder,
  body: DetectionInstanceBody<
    IdentityDetectionNode | ValueChangeDetectionNode,
    ResolvedDetectionDefinition,
    IdentityParts
  >,
  variant: IdentityVariant,
  detection: IdentityDetection,
  staging: () => SetStepStateProps,
): {
  output: DetectionOutput;
  source: DetectionSourceValues;
  classify: Parameters<typeof classifiedStages>[3];
} {
  const { node, dialect, observedRoute } = body;
  const { emits } = body.parts;
  const source = identitySourceValues(
    build,
    node,
    variant,
    dialect,
    instanceAggregateScalars(body),
  );
  const flagged = identityFlaggedColumns(node, variant, source);
  const levels = detection.alert === undefined ? null : expectAlertLevels(node.alert);
  const change = identityChange(detection, node);
  const alert =
    detection.alert === undefined || levels === null
      ? null
      : instanceAlert(
          build,
          identityAlert(variant, change, detection.alert, node, source, levels, observedRoute),
          emits,
          body,
          'records',
        );
  const columns = alert === null ? flagged : alert.machine.outputColumns;
  const time = identityTime(variant);
  return {
    source,
    output: {
      kind: variant,
      alerting: alert !== null,
      requiresCollector: emits.requiresCollector,
      emitSource: detectionEmitSource(build, variant, false, columns),
      emits: settledEmits(build, {
        kind: variant,
        kept: body.kept,
        alerting: alert !== null,
        columns,
        emits,
        metrics: null,
        source,
        identity: node.groupBy.identity,
        observedRoute,
        change,
        ...(time !== undefined && { time }),
      }),
    },
    classify:
      alert === null || levels === null ? null : { levels, flagged, alert, staging: staging() },
  };
}

/**
 * An appears or disappears detection on a host: the sightings over the
 * source, the seen set's seed and advance statements, the flagged output
 * rows, and their classification. Appears alerts are one-shot; disappears
 * retains alert state.
 */
export class SeenInstanceNode
  extends DetectionInstanceNode<SeenBody['node'], SeenBody['detection'], SeenParts>
  implements SeenStatements
{
  /** The sightings evaluation over the authored source. */
  readonly sightings: NodeQueryRun<BoundStatement>;
  /** The seed's items: the group dimensions and the projected source values. */
  readonly #seedColumns: QueryListNode<QueryAliasedSelectItemNode>;
  /** The advance statement, which every occurrence after the first runs. */
  readonly #advance: BoundStatement;
  /** The gate thresholds every advance run passes as parameters. */
  readonly #thresholds: SeenGateThresholds;
  readonly #stages: Expression;

  constructor(body: SeenBody) {
    const { build } = body;
    const { node, dialect, observedRoute } = body;
    const input = body.detection;
    const seen = 'appears' in input ? 'appears' : 'disappears';
    const detection = 'appears' in input ? input.appears : input.disappears;
    const { output, source, classify } = identityOutput(build, body, seen, detection, () =>
      'disappears' in input
        ? new AlertStateStaging(input, observedRoute, instanceAggregateScalars(body))
        : alertOutputStaging(),
    );
    super(body, output);
    const { projections } = source;
    const { advance, thresholds } = body.parts;
    this.sightings = sightingsQuery(build, node, projectionSelect(projections), dialect, body.kept);
    const seedColumns = seenSeedColumns(build, node.seen, projections);
    this.#seedColumns = seedColumns;
    this.#advance = seenAdvanceStatement(
      build,
      advance,
      { columns: seenAdvanceColumns(build, node.seen, projections), on: node.seen.advanceOn },
      body.kept,
    );
    this.#thresholds = thresholds;
    const identityColumns = [...node.groupBy.names, ...projectionNames(projections, 'carried')];
    this.#stages = classifiedStages(
      build,
      body.kept,
      [
        {
          [SEEN_TYPE]: {
            ...input,
            projections,
            sightings: this.sightings,
            statements: this,
          } satisfies SeenNodeProps,
        },
        { [STAGING_TYPE]: seenStateStaging(identityColumns) },
        nodeQueryExpression(identityOutputRun(build, seen, seedColumns, body.kept)),
      ],
      classify,
    );
  }

  /**
   * Passes the seed items, the advance and the stages to `mark`. The seen
   * stage of `#stages` holds `sightings` and passes it.
   */
  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.node(this.#seedColumns);
    markStatement(this.#advance, mark);
    markStage(this.#stages, mark, null);
  }

  protected markParts(parts: SeenParts, mark: InternedMark): void {
    markSeenParts(parts, mark);
  }

  seed(occurrenceMs: number): NodeQueryRun<SeenSeedBinding> {
    return seenSeedRun(this.#seedColumns, occurrenceMs);
  }

  advance(occurrenceMs: number, carried: AbstractExpression): NodeQueryRun<SeenAdvanceBinding> {
    return seenAdvanceRun(this.#advance, this.#thresholds, occurrenceMs, carried);
  }

  stages(): Expression {
    return this.#stages;
  }
}

/**
 * A value change detection on a host: the latest valid observation per
 * identity, the changed rows of the advanced state, and their one-shot
 * classification.
 */
export class ValueChangeInstanceNode extends DetectionInstanceNode<
  ValueChangeBody['node'],
  ValueChangeBody['detection'],
  IdentityParts
> {
  /** The observation query over the authored source. */
  readonly observations: NodeQueryRun<BoundStatement>;
  readonly #stages: Expression;

  constructor(body: ValueChangeBody) {
    const { build } = body;
    const { node, dialect } = body;
    const detection = body.detection.value_change;
    const { output, source, classify } = identityOutput(
      build,
      body,
      'value_change',
      detection,
      alertOutputStaging,
    );
    super(body, output);
    const { projections } = source;
    this.observations = valueChangeObservations(build, node, projections, dialect, body.kept);
    const identityColumns = [...node.groupBy.names, ...projectionNames(projections, 'carried')];
    this.#stages = classifiedStages(
      build,
      body.kept,
      [
        {
          [VALUE_CHANGE_TYPE]: {
            value_change: detection,
            projections,
            observations: this.observations,
          } satisfies ValueChangeNodeProps,
        },
        {
          [STAGING_TYPE]: new TableStateStaging(
            VALUE_CHANGE_STATE_KEY,
            valueChangeStateColumns(identityColumns),
          ),
        },
        nodeQueryExpression(valueChangeOutputRun(body.kept)),
      ],
      classify,
    );
  }

  /** Passes the stages to `mark`. The value change stage of `#stages` holds `observations` and passes it. */
  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    markStage(this.#stages, mark, null);
  }

  protected markParts(parts: IdentityParts, mark: InternedMark): void {
    markIdentityParts(parts, mark);
  }

  stages(): Expression {
    return this.#stages;
  }
}

/** `query` as the burn-rate evaluation stage, which validates its single result. */
function burnRateEvaluationStage(query: NodeQueryStep): Expression {
  const evaluationType: string = BURN_RATE_EVALUATION_TYPE;
  return { [evaluationType]: nodeQueryExpression(query) } as Expression;
}

/** The source values of a burn-rate node under `dialect`. */
function burnRateSourceValues(
  build: QueryBuilder,
  node: BurnRateDetectionNode,
  dialect: QueryDialect,
  aggregateScalars: readonly string[],
): DetectionSourceValues {
  return detectionNodeSourceValues(
    build,
    node,
    { aggregateScalars, outputColumns: BURN_RATE_OUTPUT_COLUMNS, projectable: false },
    dialect,
  );
}

/** The alert of a burn rate's resolved alert `definition`, whose level predicates are `levels`. */
function burnRateAlert(
  definition: NonNullable<ResolvedDetectionBurnRate['alert']>,
  node: BurnRateDetectionNode,
  source: DetectionSourceValues,
  levels: AlertLevelsNode,
  observedRoute: ObservedRoute | null,
): DetectionAlert {
  return {
    machine: {
      definition,
      groups: node.groupBy.alert,
      carriedColumns: [],
      // The evaluation stage drops the validity column, so the machine reads
      // the groups, the synthesized row, the flags, and the key.
      evaluationColumns: [
        ...node.groupBy.names,
        ...BURN_RATE_SYNTHESIZED_COLUMNS,
        ...levels.flagColumns,
        ALERT_KEY_COLUMN,
      ],
      valueColumn: BURN_RATE_COLUMNS.value,
      conditions: predicateConditions(definition),
      flags: 'evaluation',
    },
    decoration: alertDecoration(
      {
        kind: 'burn_rate',
        persistent: true,
        identity: node.groupBy.identity,
        observedRoute,
        definition,
      },
      source,
    ),
  };
}

/** The alert and emits of a stored burn-rate detection, which a retirement run lowers. */
export function burnRateRetainedAlert(
  build: QueryBuilder,
  detection: ResolvedDetectionBurnRate,
  node: BurnRateDetectionNode,
  dialect: QueryDialect,
  observedRoute: ObservedRoute | null,
  aggregateScalars: readonly string[],
): { alert: DetectionAlert; emits: ResolvedDetectionEmits } | null {
  const definition = detection.alert;
  if (definition === undefined) {
    return null;
  }
  const { levels, emits } = burnRateAlertParts(build, detection);
  return {
    alert: burnRateAlert(
      definition,
      node,
      burnRateSourceValues(build, node, dialect, aggregateScalars),
      expectAlertLevels(levels),
      observedRoute,
    ),
    emits,
  };
}

/**
 * A burn-rate detection on a host, whose SLI the host view's measures
 * resolve: the readings over the lattice's windows and their burns, and the
 * alert stages.
 */
export class BurnRateInstanceNode extends DetectionInstanceNode<
  BurnRateBody['node'],
  BurnRateBody['detection'],
  BurnRateParts
> {
  /** The evaluation without a lookback limit. */
  readonly evaluation: NodeQueryRun<BoundStatement>;
  /** The definition's distinct reading windows ({@link BurnRateParts.windows}). */
  readonly #windows: readonly number[];
  /** The alert and staging stages after the evaluation stage. */
  readonly #alertStages: readonly unknown[];
  readonly #stages: Expression;

  constructor(body: BurnRateBody) {
    const { build } = body;
    const { node, dialect, observedRoute } = body;
    const detection = body.detection.burn_rate;
    const definition = detection.alert;
    const { emits, levels, windows, statement } = body.parts;
    const aggregateScalars = instanceAggregateScalars(body);
    const source = burnRateSourceValues(build, node, dialect, aggregateScalars);
    const alert =
      definition === undefined || levels === null
        ? null
        : instanceAlert(
            build,
            burnRateAlert(definition, node, source, levels, observedRoute),
            emits,
            body,
            'settled',
          );
    const sli = resolveBurnRateSLI(detection, body.view.relations);
    const columns =
      alert === null
        ? [...node.groupBy.names, ...BURN_RATE_SYNTHESIZED_COLUMNS]
        : alert.machine.outputColumns;
    super(body, {
      kind: 'burn_rate',
      alerting: alert !== null,
      requiresCollector: emits.requiresCollector,
      emitSource: detectionEmitSource(build, 'burn_rate', false, columns),
      emits: settledEmits(build, {
        kind: 'burn_rate',
        kept: body.kept,
        alerting: alert !== null,
        columns,
        emits,
        metrics: alert?.metrics ?? null,
        source,
        identity: node.groupBy.identity,
        observedRoute,
      }),
    });
    this.#windows = windows;
    this.evaluation = burnRateQuery(
      burnRateSLIStatement(build, statement, sli, body.kept),
      windows,
    );
    this.#alertStages =
      alert === null
        ? []
        : [
            ...alert.stages,
            {
              [STAGING_TYPE]: new AlertStateStaging(
                body.detection,
                observedRoute,
                aggregateScalars,
              ),
            },
          ];
    this.#stages = pipeline([burnRateEvaluationStage(this.evaluation), ...this.#alertStages]);
  }

  /**
   * Passes the evaluation and the alert stages to `mark`. `#windows` holds
   * numbers, and `#stages` is the pipeline of the evaluation and the alert
   * stages.
   */
  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    markNodeQueryRun(this.evaluation, mark, markStatement);
    markStages(this.#alertStages, mark, null);
  }

  protected markParts(parts: BurnRateParts, mark: InternedMark): void {
    markBurnRateParts(parts, mark);
  }

  /** A run of the evaluation with each reading's window bounded by `lookbackLimitMs`. */
  query(lookbackLimitMs: number): NodeQueryRun<BoundStatement> {
    return burnRateRun(this.evaluation, this.#windows, lookbackLimitMs);
  }

  stages(lookbackLimitMs: number | null): Expression {
    return lookbackLimitMs === null
      ? this.#stages
      : pipeline([burnRateEvaluationStage(this.query(lookbackLimitMs)), ...this.#alertStages]);
  }
}

/**
 * The instance node of the kind of `detection`, whose authored parts `node`
 * lowers and whose document and resolved settings fix `parts`. `kept` is
 * whether the detect step keeps the node across runs
 * ({@link DetectionInstanceBody.kept}).
 */
export function detectionInstanceNode(
  build: QueryBuilder,
  node: DetectionNode,
  detection: ResolvedDetectionDefinition,
  parts: DetectionParts,
  host: DetectionHost,
  kept: boolean,
): DetectionInstanceNode {
  // Only the host's fields: a caller may pass a body with other fields.
  const base = {
    dialect: host.dialect,
    view: host.view,
    observedRoute: host.observedRoute,
    stepIndex: host.stepIndex,
    kept,
    build,
  };
  if ('extract' in detection && 'extract' in parts) {
    return new ExtractInstanceNode({
      ...base,
      node: expectNode(node, ExtractDetectionNode),
      detection,
      parts: parts.extract,
    });
  }
  if (('appears' in detection || 'disappears' in detection) && 'seen' in parts) {
    return new SeenInstanceNode({
      ...base,
      node: expectNode(node, IdentityDetectionNode),
      detection,
      parts: parts.seen,
    });
  }
  if ('value_change' in detection && 'value_change' in parts) {
    return new ValueChangeInstanceNode({
      ...base,
      node: expectNode(node, ValueChangeDetectionNode),
      detection,
      parts: parts.value_change,
    });
  }
  if ('changes' in detection && 'changes' in parts) {
    return new ChangesInstanceNode({
      ...base,
      node: expectNode(node, ChangesDetectionNode),
      detection,
      parts: parts.changes,
    });
  }
  if ('burn_rate' in detection && 'burn_rate' in parts) {
    return new BurnRateInstanceNode({
      ...base,
      node: expectNode(node, BurnRateDetectionNode),
      detection,
      parts: parts.burn_rate,
    });
  }
  if ('threshold' in detection && 'threshold' in parts) {
    return new ThresholdInstanceNode({
      ...base,
      node: expectNode(node, ThresholdDetectionNode),
      detection,
      parts: parts.threshold,
    });
  }
  throw new TypeError('A detection instance requires the parts of its own kind.');
}

/** The values a {@link DetectionStepNode} is built from. */
export interface DetectionStepBody extends DetectionHost {
  /** The workflow definition, or the template invocation, whose execute is the detection. */
  readonly definition: WorkflowDefinitionNode | WorkflowInvocationNode;
}

/** What a {@link DetectionStepNode} holds: its instance node, the settings a run resolves, or the lowering error. */
type DetectionStep =
  | { readonly instance: DetectionInstanceNode }
  | {
      readonly perRun: Record<string, unknown>;
      readonly detection: DetectionDefinition;
      readonly node: DetectionNode;
    }
  | { readonly error: unknown };

/**
 * The detect step of a workflow on a host under a dialect. When the
 * workflow document resolves every runtime setting, the step builds its
 * {@link DetectionInstanceNode} when it is constructed and keeps it across
 * runs; otherwise each run resolves {@link runtimeSettings} and builds an
 * instance node with them. The instance statements of the kept node hold the
 * prepared statements of the step. A `WorkflowInstanceNode` owns its step and
 * releases the step with those statements when it is disposed.
 */
export class DetectionStepNode extends QueryObjectNode<'detection_step', DetectionStepBody> {
  readonly #step: DetectionStep;

  constructor(body: DetectionStepBody) {
    super('detection_step', body);
    this.#step = detectionStep(body.definition, body);
  }

  /**
   * Passes the definition, the view, and the instance or the detection node
   * of the step to `mark`.
   */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.definition);
    mark.node(this.body.view);
    const step = this.#step;
    if ('instance' in step) {
      mark.node(step.instance);
    } else if ('node' in step) {
      mark.node(step.node);
    }
  }

  /**
   * The settings an `@expr/resolve` evaluates in each run, or `null` when
   * the workflow document resolves them.
   */
  get runtimeSettings(): Record<string, unknown> | null {
    const step = this.#step;
    return 'perRun' in step ? step.perRun : null;
  }

  /**
   * The instance node of the step: the one the document's settings resolve,
   * or, for settings a run resolves, a new instance node with `settings`,
   * the value of {@link runtimeSettings} the run evaluated. Throws the error
   * of a detection that cannot be lowered.
   */
  instance(settings: unknown): DetectionInstanceNode {
    const step = this.#step;
    if ('error' in step) {
      throw step.error;
    }
    if ('instance' in step) {
      return step.instance;
    }
    const resolved = applyDetectionRuntimeSettings(step.detection, settings);
    // The table of the definition stores what the instance builds, so a run
    // whose settings repeat reads those nodes and the statements kept on them.
    // Settings that differ per run add nodes for each distinct value.
    const { build } = this.body.definition;
    return detectionInstanceNode(
      build,
      step.node,
      resolved,
      detectionParts(build, step.node, resolved),
      this.body,
      false,
    );
  }
}

/** The step of `definition` on `host`: see {@link DetectionStep}. */
function detectionStep(
  definition: WorkflowDefinitionNode | WorkflowInvocationNode,
  host: DetectionHost,
): DetectionStep {
  const lowered = workflowDetectionStep(definition);
  const { execute } = definition;
  if (lowered === null || !('detect' in execute)) {
    return {
      error: new TypeError('A detection step requires a workflow whose execute is a detection.'),
    };
  }
  if ('error' in lowered) {
    return { error: lowered.error };
  }
  const { node, settings } = lowered;
  if ('perRun' in settings) {
    return { perRun: settings.perRun, detection: execute.detect, node };
  }
  if ('error' in settings) {
    return { error: settings.error };
  }
  try {
    return {
      instance: detectionInstanceNode(
        definition.build,
        node,
        settings.resolved,
        settings.parts,
        host,
        true,
      ),
    };
  } catch (error) {
    return { error };
  }
}
