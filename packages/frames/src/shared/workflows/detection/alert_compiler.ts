import { float64, utf8, type DataType } from '@uwdata/flechette';
import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  nodeQueryExpression,
  type NodeQueryStep,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import {
  constantSource,
  type SourceInput,
} from '../../blocks/runtime/expressions/expression_source.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { TimerangeContext } from '../../blocks/runtime/timerange_context.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { triggerContextValue$ } from '../../effects/trigger_context_value.ts';
import { expectTable } from '../../values/lift.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from '../runtime/run_context.ts';
import type { SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import type { StagedStateWrite } from '../runtime/step_staging_context.ts';
import { WorkflowExpressionOutsideRunError } from '../runtime/workflow_runtime_errors.ts';
import { ALERT_ATTRIBUTES } from '../records/record_attributes.ts';
import type { TriggerContextValue, WorkflowFrame } from '../../effects/trigger_context.ts';
import { groupTypesOf } from './detection_state.ts';
import type { ObservedRoute } from './observed_route.ts';
import { ALERT_JOIN_COLUMNS, validateAlertEvaluation } from './alert_columns.ts';
import type { AlertMachine } from './alert_machine.ts';
import { ALERT_KEY_COLUMN, emptyAlertState, readAlertState } from './alert_state.ts';

/**
 * The internal alert-machine node — never authorable; a stateful detection
 * variant's compiled pipeline places it over the variant's lowered
 * evaluation. Registered only by `createWorkflowRegistries`.
 */
export const ALERT_TYPE = '@expr/alert';

/** The `@expr/alert` input: the machine a detection instance builds, and how a run treats its result. */
export interface AlertStageProps {
  machine: AlertMachine;
  /** Whether the caller checkpoints the resulting alert state. */
  persistState: boolean;
  /** Internal coverage gate that suppresses evaluation rows and holds existing instances. */
  holdWhen?: (table: Table) => boolean;
}

/**
 * Passes the machine of `props` to `mark`, and the coverage gate, a function
 * that the mark records as a value it cannot enter.
 */
export function markAlertStageProps(
  {
    machine,
    holdWhen,
  }: MarkedFields<AlertStageProps, { machine: 'mark'; persistState: 'skip'; holdWhen: 'mark' }>,
  mark: InternedMark,
): void {
  mark.holder(machine);
  mark.value(holdWhen);
}

/** Public output, lifecycle transitions, and optional state for the caller to checkpoint. */
export interface AlertNodeResult {
  output: Table;
  /** Persisted alert state; null for one-shot classifications and retirement runs. */
  state: Table | null;
  /** All transition rows, including resolutions for absent source rows. */
  transitions: Table;
  /** What a retirement run needs after the definition changes. */
  retirement: AlertRetirement;
}

/** A resolved detection variant whose alert state can carry between occurrences. */
export type StatefulAlertDetection = Extract<
  ResolvedDetectionDefinition,
  { threshold: unknown } | { disappears: unknown } | { burn_rate: unknown }
>;

/** A {@link StatefulAlertDetection} without its `then` branches, which retirement planning does not read. */
export type RetainedAlertDetection = WithoutThen<StatefulAlertDetection>;

type WithoutThen<D> = D extends unknown ? { [K in keyof D]: Omit<D[K], 'then'> } : never;

/** Version of the stored retirement context; increment it when its fields change meaning. */
export const ALERT_RETIREMENT_CONTEXT_VERSION = 4;

/**
 * The resolved detection definition and run context used to plan retirement
 * records after a workflow definition changes. The context is stored beside
 * alert state and contains JSON-safe values.
 */
export interface AlertRetirementContext {
  version: typeof ALERT_RETIREMENT_CONTEXT_VERSION;
  /** The resolved definition of the detection that stored the context. */
  detection: RetainedAlertDetection;
  /** The observed route from the run that stored the context. */
  observedRoute: ObservedRoute | null;
  /** Names of aggregate scalars on the detection's `from` view table. */
  aggregateScalars: readonly string[];
  /** The frame of the run that stored the context; `null` for a workflow without a host frame. */
  workflowFrame: WorkflowFrame | null;
}

/** The record frame and empty evaluation table used by a retirement run. */
export interface AlertRetirement {
  /**
   * Set by `@expr/alert_record` to the frame on its records; `null` for a
   * workflow without a host frame.
   */
  workflowFrame: WorkflowFrame | null;
  evaluation: Table;
}

/** Validates the machine result consumed by record decoration and state staging. */
export function expectAlertResult(value: unknown): AlertNodeResult {
  if (
    typeof value === 'object' &&
    value !== null &&
    'output' in value &&
    'state' in value &&
    value.output instanceof Table &&
    (value.state === null || value.state instanceof Table) &&
    'transitions' in value &&
    value.transitions instanceof Table &&
    'retirement' in value &&
    typeof value.retirement === 'object' &&
    value.retirement !== null &&
    'evaluation' in value.retirement &&
    value.retirement.evaluation instanceof Table
  ) {
    return value as AlertNodeResult;
  }
  throw new TypeError(
    `${ALERT_TYPE} settled an unexpected value; expected { output, state, transitions, retirement }.`,
  );
}

/** The state selector of {@link alertOutputStaging}, which stages nothing. */
function stagesNoState(): Record<string, StagedStateWrite> {
  return {};
}

function alertOutput(value: unknown): unknown {
  return expectAlertResult(value).output;
}

const ALERT_OUTPUT_STAGING: SetStepStateProps = Object.freeze({
  state: stagesNoState,
  output: alertOutput,
});

/**
 * The one-shot variant of `AlertStateStaging`: the output flows on and
 * the machine state is discarded. The appears pipeline ends with this — an
 * appearance fires once and nothing resolves it, so carrying the machine's
 * firing instances would only manufacture resolves when the row (each
 * appearance appears exactly once) is absent from the next occurrence.
 */
export function alertOutputStaging(): SetStepStateProps {
  return ALERT_OUTPUT_STAGING;
}

/** Evaluates lifecycle transitions and returns output, carried state, and transition rows without emitting records. */
class AlertExpression extends ExpressionInstance<
  OperableExpressionInput<AlertStageProps>,
  unknown
> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly children: KeyedSlots;
  private readonly stages: Stages;
  private input: OperableExpressionInput<AlertStageProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.children = new KeyedSlots(env);
    this.stages = new Stages(env);
  }

  next(input: OperableExpressionInput<AlertStageProps>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<AlertStageProps>(input);
    this.from.set(from);
    this.input = input;
    const context = this.env.context;
    this.output$.next(
      this.stages.switchMap(
        [
          optionalContextValue$(WorkflowRunContext, context),
          triggerContextValue$(ALERT_TYPE, context),
          optionalContextValue$(TimerangeContext, context),
        ],
        (run, trigger, timerange) => {
          if (run === undefined) {
            throw new WorkflowExpressionOutsideRunError(ALERT_TYPE);
          }
          if (timerange === undefined) {
            throw new DetectionConfigError(
              'an alert judges its occurrence window, so it requires a schedule.',
            );
          }
          return this.execute(props, run, trigger, timerange);
        },
        {
          guard: oneEmission('@expr/alert: the run, trigger, and timerange contexts'),
          // Suspension retries reuse the completed machine evaluation.
          share: 'retain',
        },
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.children.dispose();
    this.stages.dispose();
    this.output$.complete();
  }

  private execute(
    props: AlertStageProps,
    run: WorkflowRunContextValue,
    trigger: TriggerContextValue,
    timerange: Timerange,
  ): SourceInput<AlertNodeResult> {
    const { machine } = props;
    const stages = this.stages;
    const occurrence = {
      ms: timerange.end,
      iso: new Date(timerange.end).toISOString(),
    };
    const { instanceColumns } = machine;
    const prior = readAlertState(run.state, instanceColumns);
    const evaluation$ = stages.switchMap([this.from], (value) => {
      const evaluated = expectTable(value);
      const hold = props.holdWhen?.(evaluated) ?? false;
      const order = machine.order(expr('@expr/raw', constantSource(evaluated)));
      if (order === null) {
        return constantSource({ evaluated, hold });
      }
      return stages.map(
        [this.children.evaluate('alert:order', nodeQueryExpression(order))],
        (table) => ({ evaluated: expectTable(table), hold }),
      );
    });
    return stages.switchMap(
      [evaluation$],
      ({ evaluated, hold }) => {
        validateAlertEvaluation(evaluated, machine);
        const held = hold ? evaluated.slice(0, 0) : evaluated;
        const table = held.numCols === 0 ? emptyEvaluation(prior, machine) : held;
        if (table.names.join('\0') !== machine.evaluationColumns.join('\0')) {
          throw new TypeError(
            `The evaluation's columns (${table.names.join(', ')}) differ from the columns the detection selects (${machine.evaluationColumns.join(', ')}).`,
          );
        }
        const state = prior ?? emptyAlertState(groupTypesOf(table, instanceColumns));
        const query = machine.transition({
          evaluation: expr('@expr/raw', constantSource(table)),
          state: expr('@expr/raw', constantSource(state)),
          occurrence,
          hold,
          workflowRef: trigger.workflowRef,
        });
        return stages.switchMap(
          [this.children.evaluate('alert:machine', nodeQueryExpression(query))],
          (machined) => {
            const advanced = expectTable(machined);
            const duplicated = duplicatedInstance(advanced);
            if (duplicated !== null) {
              throw new DetectionConfigError(
                `the evaluation has two rows for instance ${duplicated}; group_by must identify each instance once per occurrence.`,
              );
            }
            const rejected = rejectedCount(advanced);
            if (rejected > 0) {
              trigger.log({
                level: 'warn',
                message: `alert limit ${machine.limit} rejected ${rejected} new instances this occurrence.`,
                input: { limit: machine.limit, rejected },
                runId: trigger.runId,
                stepIndex: trigger.stepIndex,
              });
            }
            const over = (label: string, query: NodeQueryStep) =>
              stages.map([this.children.evaluate(label, nodeQueryExpression(query))], expectTable, {
                guard: oneEmission(`@expr/alert: ${label}`),
              });
            const source = expr('@expr/raw', constantSource(advanced));
            return stages.map(
              [
                props.persistState
                  ? over('alert:state', machine.stateProjection(source))
                  : constantSource(null),
                over('alert:output', machine.outputProjection(source)),
              ],
              (carriedState, output): AlertNodeResult => ({
                output,
                state: carriedState,
                transitions: advanced,
                retirement: { workflowFrame: null, evaluation: table.slice(0, 0) },
              }),
            );
          },
          { guard: oneEmission('@expr/alert: the machine') },
        );
      },
      { guard: oneEmission('@expr/alert: the evaluation') },
    );
  }
}

/**
 * The carried `noemata.alert` table, or `null` on the first run. The schema
 * reserves `noemata.*` state keys, so an entry that is not a table, or a
 * table without the state columns (one persisted by an earlier layout), is
 * state from before this workflow's current shape; each names the remedy
 * rather than failing every occurrence with a bare database error.
 */

/**
 * An engine may return a schemaless table for an empty occurrence. The join
 * still reads the evaluation's columns, so this builds an empty table with
 * the columns the detection selects. The instance columns take the carried
 * state's types, and every carried instance then reads as absent. With no
 * carried state they are typed as text; that state has no rows and is not
 * persisted ({@link alertStateStaging}), so the guess never meets a typed
 * evaluation. The key column is text, and the other columns are doubles.
 */
function emptyEvaluation(prior: Table | null, machine: AlertMachine): Table {
  const { instanceColumns, evaluationColumns } = machine;
  const groups: Record<string, DataType> = {
    [ALERT_KEY_COLUMN]: utf8(),
    ...(prior === null
      ? Object.fromEntries(instanceColumns.map((name) => [name, utf8()]))
      : groupTypesOf(prior, instanceColumns)),
  };
  return Table.fromArrays(Object.fromEntries(evaluationColumns.map((name) => [name, []])), {
    types: Object.fromEntries(evaluationColumns.map((name) => [name, groups[name] ?? float64()])),
  });
}

/**
 * The label of an instance the evaluation holds two rows for, or `null`:
 * the join counts the rows per instance, and a group_by that does not
 * identify each instance once fails before any state is staged.
 */
function duplicatedInstance(advanced: Table): string | null {
  if (advanced.numRows === 0) {
    return null;
  }
  const duplicates = Array.from(advanced.getChild(ALERT_JOIN_COLUMNS.duplicates).toArray());
  const index = duplicates.findIndex((count) => Number(count) > 1);
  return index < 0 ? null : String(advanced.getChild(ALERT_ATTRIBUTES.label).toArray()[index]);
}

function rejectedCount(advanced: Table): number {
  if (advanced.numRows === 0 || !advanced.hasColumn(ALERT_JOIN_COLUMNS.rejected)) {
    return 0;
  }
  return Number(advanced.getChild(ALERT_JOIN_COLUMNS.rejected).toArray()[0] ?? 0);
}

export default AlertExpression;
