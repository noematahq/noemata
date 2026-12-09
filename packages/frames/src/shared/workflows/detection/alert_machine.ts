import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  AlertLevelCondition,
  AlertStateDefinition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  BoundStatement,
  NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { markStatement } from '../../db/instance_statement.ts';
import {
  alertMachineConfig,
  type AlertFlagSource,
  type AlertRetireReason,
} from './alert_config.ts';
import {
  alertJoinArguments,
  alertJoinColumns,
  alertOrder,
  alertOrderRun,
  alertOutputColumns,
  alertOutputNames,
  alertOutputProjection,
  alertOutputProjectionRun,
  alertStateItems,
  alertStateProjection,
  alertStateProjectionRun,
  markAlertOrder,
  type AlertOrder,
} from './alert_query.ts';
import { ALERT_FLAG_COLUMNS, ALERT_ORDER_COLUMN } from './alert_columns.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import type { AlertGroupsNode } from './alert_groups_node.ts';
import {
  alertTransitionArguments,
  alertTransitionColumns,
  alertTransitionRun,
  markAlertTransitionArguments,
  type AlertTransitionArguments,
  type AlertTransitionBinding,
  type AlertTransitionRun,
} from './alert_transition_query.ts';

/** What a kind hands the alert machine of an alerting detection when its instance is constructed. */
export interface AlertMachineInput {
  /** The authored alert definition with the runtime settings applied. */
  readonly definition: AlertStateDefinition<unknown>;
  /** The join parts of the machine's group dimensions; a changes detection adds its finding boundary. */
  readonly groups: AlertGroupsNode;
  /**
   * Evaluation columns stored with each instance beside the group
   * dimensions. Transition rows for absent instances read these columns
   * from state.
   */
  readonly carriedColumns: readonly string[];
  /**
   * The columns the kind's evaluation selects, in order, before an authored
   * `order_by` adds its rank. The last is the key column, which the
   * evaluation statement computes with `groups.keyItem`.
   */
  readonly evaluationColumns: readonly string[];
  /** The evaluation column holding the numeric reading, or `null` for a kind without one. */
  readonly valueColumn: string | null;
  /** Each level's condition in record vocabulary, or empty for a kind without conditions. */
  readonly conditions: Partial<Record<AlertLevel, AlertLevelCondition>>;
  /**
   * The statement that computes the presence marker and the level flags. A
   * machine whose transition computes them reads a value column, and each
   * of its conditions is a comparator; its `evaluationColumns` hold no flag
   * columns.
   */
  readonly flags: AlertFlagSource;
  /**
   * The reason a retirement run retires each firing instance in the carried
   * state with, or `null` for an evaluation run. A retirement run's
   * evaluation has no rows.
   */
  readonly retire: AlertRetireReason | null;
  /** The index of the detect step, which the event ids hash. */
  readonly stepIndex: number;
  /**
   * Whether the machine's owner keeps it across runs: the machine of a
   * detection instance node that its detect step keeps. The transition
   * statements and the two projections of a kept machine are instance
   * statements, which keep their compiles. A machine that a run builds, such as a retirement run's, keeps
   * none.
   */
  readonly kept: boolean;
}

/**
 * The alert machine of a detect step: its configuration, the arguments of
 * its statements, and the columns of its rows, built when the step's
 * instance node is constructed. Each statement method returns a run of the
 * statement's module-level node query with the machine's arguments.
 */
export class AlertMachine implements InternedHolder {
  /** See `AlertMachineConfig.valueColumn`. */
  readonly valueColumn: string | null;
  /** See `AlertMachineConfig.limit`. */
  readonly limit: number | null;
  /** See `AlertMachineConfig.retire`. */
  readonly retire: AlertRetireReason | null;
  /** The machine's group dimensions. */
  readonly groupBy: readonly string[];
  /** The group dimensions, then the carried columns. */
  readonly instanceColumns: readonly string[];
  /**
   * The columns of the evaluation that the transition reads: the kind's,
   * ending with the key column, then the rank of an authored `order_by`.
   */
  readonly evaluationColumns: readonly string[];
  /** See {@link AlertMachineInput.flags}. */
  readonly flags: AlertFlagSource;
  /** The order stage's arguments of an authored `order_by`, or `null` without one. */
  readonly #order: AlertOrder | null;
  readonly #transition: AlertTransitionArguments;
  /** The state projection, bound when the machine is constructed. */
  readonly #stateProjection: BoundStatement;
  /** The output projection, bound when the machine is constructed. */
  readonly #outputProjection: BoundStatement;

  /** `build` are the builders of the workflow whose detection the machine runs. */
  constructor(build: QueryBuilder, input: AlertMachineInput) {
    const { groups } = input;
    if (input.evaluationColumns.at(-1) !== ALERT_KEY_COLUMN) {
      throw new TypeError(`An alert evaluation selects ${ALERT_KEY_COLUMN} as its last column.`);
    }
    // The statements read the rest of the configuration when they are bound.
    const config = alertMachineConfig(input);
    this.valueColumn = config.valueColumn;
    this.limit = config.limit;
    this.retire = config.retire;
    this.groupBy = groups.names;
    this.instanceColumns =
      input.carriedColumns.length === 0 ? groups.names : [...groups.names, ...input.carriedColumns];
    this.evaluationColumns =
      config.orderBy === null
        ? input.evaluationColumns
        : [...input.evaluationColumns, ALERT_ORDER_COLUMN];
    this.flags = config.flags;
    if (config.flags === 'transition') {
      expectComparators(config.conditions);
    }
    const join = alertJoinArguments(
      build,
      { groups, carried: input.carriedColumns, config },
      this.#joinedColumns,
    );
    this.#transition = alertTransitionArguments(
      build,
      config,
      join,
      groups.identity,
      input.stepIndex,
      input.kept,
    );
    this.#order = config.orderBy === null ? null : alertOrder(build, config.orderBy);
    const stateItems = alertStateItems(build, this.instanceColumns);
    this.#stateProjection = alertStateProjection(build, stateItems, input.kept);
    this.#outputProjection = alertOutputProjection(
      build,
      alertOutputColumns(build, this.evaluationColumns, stateItems),
      input.kept,
    );
  }

  /** See {@link AlertMachineInput.kept}. */
  get kept(): boolean {
    return this.#transition.statements.kept;
  }

  /** The evaluation's columns as the join reads them: with the flags that the transition computes appended. */
  get #joinedColumns(): readonly string[] {
    return this.flags === 'transition'
      ? [...this.evaluationColumns, ...ALERT_FLAG_COLUMNS]
      : this.evaluationColumns;
  }

  /**
   * The columns of the transition rows, which the transition records read.
   * The records' emits read them when the detection's instance node is
   * constructed.
   */
  get transitionColumns(): readonly string[] {
    return alertTransitionColumns(
      alertJoinColumns(this.instanceColumns, this.#joinedColumns),
      this.retire !== null,
    );
  }

  /** The columns of the output rows, which the alert metrics and settled emits read. */
  get outputColumns(): readonly string[] {
    return alertOutputNames(this.evaluationColumns);
  }

  /**
   * Passes the order, the arguments of the transition statement and the
   * two projections to `mark`. The config is authored data.
   */
  markInterned(mark: InternedMark): void {
    // `valueColumn`, `groupBy`, `instanceColumns` and `evaluationColumns`
    // are names; `limit`, `retire` and `flags` are values.
    if (this.#order !== null) {
      markAlertOrder(this.#order, mark);
    }
    markAlertTransitionArguments(this.#transition, mark);
    markStatement(this.#stateProjection, mark);
    markStatement(this.#outputProjection, mark);
  }

  /** The order stage over `evaluation`, or `null` without an authored `order_by`. */
  order(evaluation: AbstractExpression): NodeQueryRun<AlertOrder> | null {
    return this.#order === null ? null : alertOrderRun(this.#order, evaluation);
  }

  /** The join, transition, state, and record columns of one occurrence. */
  transition(run: AlertTransitionRun): NodeQueryRun<AlertTransitionBinding> {
    return alertTransitionRun(this.#transition, run);
  }

  /** The state to carry out of the transition rows `advanced`. */
  stateProjection(advanced: AbstractExpression): NodeQueryRun<BoundStatement> {
    return alertStateProjectionRun(this.#stateProjection, advanced);
  }

  /** The output rows of the evaluation out of the transition rows `advanced`. */
  outputProjection(advanced: AbstractExpression): NodeQueryRun<BoundStatement> {
    return alertOutputProjectionRun(this.#outputProjection, advanced);
  }
}

/**
 * Throws a `TypeError` for a condition of `conditions` that is not a
 * comparator, which a transition that computes the flags cannot read.
 */
function expectComparators(conditions: Partial<Record<AlertLevel, AlertLevelCondition>>): void {
  for (const condition of Object.values(conditions)) {
    if (!('comparator' in condition)) {
      throw new TypeError('A transition that computes the alert flags reads comparator levels.');
    }
  }
}
