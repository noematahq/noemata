import type { Observable } from 'rxjs';
import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { ContextKeyLike } from '../../blocks/runtime/context/context_key.ts';
import { ScopeOverlay } from '../../blocks/runtime/context/scope_overlay.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import {
  constantSource,
  type SourceInput,
} from '../../blocks/runtime/expressions/expression_source.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { TimerangeContext } from '../../blocks/runtime/timerange_context.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { expectTable } from '../../values/lift.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import { WorkflowRunContext, type WorkflowRunContextValue } from '../runtime/run_context.ts';
import type { SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import { WorkflowExpressionOutsideRunError } from '../runtime/workflow_runtime_errors.ts';
import { nodeQueryExpression } from '../../blocks/nodes/expressions/query/node_query.ts';
import { readCarriedTable, groupTypesOf } from './detection_state.ts';
import {
  CHANGES_CURSOR_COLUMNS,
  CHANGES_STATE_KEY,
  emptyChangesCursors,
} from './changes_cursor.ts';
import {
  changesGrid,
  changesMinSegmentSize,
  changesSeriesWindow,
  composeChangesAnnotation,
  validateChangesGroupNames,
  type ChangesSeriesStatements,
} from './changes_evaluation.ts';
import { changesOutputColumns } from './changes_query.ts';

/**
 * The internal change-detection node — never authorable; a `changes`
 * detection's compiled pipeline starts with it. Registered only by
 * `createWorkflowRegistries`.
 */
export const CHANGES_TYPE = '@expr/changes_detect';

/**
 * What the node settles: the confirmed, not yet recorded findings for the
 * rest of the pipeline, and the cursors to stage, already in their persisted
 * table form.
 */
export interface ChangesNodeResult {
  output: Table;
  state: Table;
}

function expectChangesResult(value: unknown): ChangesNodeResult {
  if (
    typeof value === 'object' &&
    value !== null &&
    'output' in value &&
    'state' in value &&
    value.output instanceof Table &&
    value.state instanceof Table
  ) {
    return value as ChangesNodeResult;
  }
  throw new TypeError(`${CHANGES_TYPE} settled an unexpected value; expected { output, state }.`);
}

function changesState(value: unknown): ReturnType<SetStepStateProps['state']> {
  return { [CHANGES_STATE_KEY]: { set: expectChangesResult(value).state.withSource(undefined) } };
}

function changesOutput(value: unknown): unknown {
  return expectChangesResult(value).output;
}

const CHANGES_STATE_STAGING: SetStepStateProps = Object.freeze({
  state: changesState,
  output: changesOutput,
});

/**
 * The `@expr/set_step_state` props that stage a {@link ChangesNodeResult}:
 * the cursors under {@link CHANGES_STATE_KEY}, the output table flowing on.
 */
export function changesStateStaging(): SetStepStateProps {
  return CHANGES_STATE_STAGING;
}

/** The definition of a `changes` detection and its instance node's statements. */
export interface ChangesNodeProps {
  detection: ResolvedDetectionChanges;
  statements: ChangesSeriesStatements;
}

/**
 * Passes the statements of `props` to `mark`: the instance node that built
 * the stage. The detection is authored data.
 */
export function markChangesNodeProps(
  { statements }: MarkedFields<ChangesNodeProps, { detection: 'skip'; statements: 'mark' }>,
  mark: InternedMark,
): void {
  mark.value(statements);
}

/** Evaluate the bucket series through normal query routing and stage confirmed findings and cursors. */
class ChangesExpression extends ExpressionInstance<ChangesNodeProps, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly children: KeyedSlots;
  private readonly stages: Stages;
  private input: ChangesNodeProps | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.children = new KeyedSlots(env);
    this.stages = new Stages(env);
  }

  next(input: ChangesNodeProps): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    const context = this.env.context;
    this.output$.next(
      this.stages.switchMap(
        [
          optionalContextValue$(WorkflowRunContext, context),
          optionalContextValue$(TimerangeContext, context),
        ],
        (run, timerange) => {
          if (run === undefined) {
            throw new WorkflowExpressionOutsideRunError(CHANGES_TYPE);
          }
          if (timerange === undefined) {
            throw new DetectionConfigError(
              'a changes detection evaluates its occurrence grid, so it requires a schedule.',
            );
          }
          return this.execute(input, run, timerange);
        },
        {
          guard: oneEmission('@expr/changes_detect: the run and timerange contexts'),
          // As in `@expr/seen`: a suspension retry resubscribes, and an
          // abort-on-zero-subscribers share would re-run the evaluation.
          share: 'retain',
        },
      ),
    );
  }

  dispose(): void {
    this.children.dispose();
    this.stages.dispose();
    this.output$.complete();
  }

  private execute(
    { detection: props, statements }: ChangesNodeProps,
    run: WorkflowRunContextValue,
    timerange: Timerange,
  ): SourceInput<ChangesNodeResult> {
    const stages = this.stages;
    const groupBy = validateChangesGroupNames(props);
    const grid = changesGrid(props, timerange);
    const window = changesSeriesWindow(timerange, grid, run.lookbackLimitMs);
    const prior = readCarriedTable({
      state: run.state,
      key: CHANGES_STATE_KEY,
      subject: "the change cursors' table",
      requiredColumns: [...groupBy, CHANGES_CURSOR_COLUMNS.cursor],
    });
    const segmentToleranceMs = changesMinSegmentSize(props) * grid.intervalMs;
    const overlay = new Map<ContextKeyLike, Observable<unknown>>([
      [TimerangeContext, constantSource(window)],
    ]);
    const pipelineType: string = '@expr/pipeline';
    const annotations = {
      [pipelineType]: [...statements.steps(grid), composeChangesAnnotation(props, groupBy)],
    } as Expression;
    const raw = (table: Table) => expr('@expr/raw', constantSource(table));
    const evaluate = (label: string, query: Expression) =>
      stages.map([this.children.evaluate(label, query)], expectTable, {
        guard: oneEmission(`@expr/changes_detect: ${label}`),
      });
    return stages.switchMap(
      [
        this.children.evaluate(
          'changes:annotations',
          annotations,
          this.env.withContext(new ScopeOverlay(this.env.context, overlay)),
        ),
      ],
      (value) => {
        const annotated = expectTable(value);
        const cursors = prior ?? emptyChangesCursors(groupTypesOf(annotated, groupBy));
        const priorExpression = raw(cursors);
        const unrecorded$ = evaluate(
          'changes:unrecorded',
          nodeQueryExpression(
            statements.unrecorded(raw(annotated), priorExpression, {
              segmentToleranceMs,
              intervalMs: grid.intervalMs,
            }),
          ),
        );
        return stages.switchMap([unrecorded$], (unrecorded) =>
          stages.map(
            [
              evaluate(
                'changes:cursors',
                nodeQueryExpression(
                  statements.cursors(raw(unrecorded), priorExpression, window.start),
                ),
              ),
            ],
            (state): ChangesNodeResult => {
              return { output: unrecorded.select(changesOutputColumns(groupBy)), state };
            },
          ),
        );
      },
      { guard: oneEmission('@expr/changes_detect: the annotated series') },
    );
  }
}

export default ChangesExpression;
