import { map } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ExprGroupingSetInput,
  ExprGroupingSetProps,
} from '@noemata/frames-schema/blocks/nodes/expressions/grouping_set/grouping_set_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { AuthoredQueryRun } from '../query/authored_query_run.ts';
import {
  GROUPING_LABEL_COLUMN,
  GROUPING_SET_SOURCE,
  requireGroupingLabel,
} from './grouping_set_query.ts';

/**
 * `@expr/grouping_set`. It runs one `@expr/unbound_query`: an inner level
 * that selects the set's rows (`WHERE <label> = '<set>'`), and the input's
 * query body over that level. The in-memory planner runs the query when it
 * can, in the SQL worker when one is configured; otherwise the source goes to
 * the database as an external table. The label column is then dropped from
 * the result.
 *
 * Both levels are unbound because the source already ran under its own window
 * and filters. The result then keeps the source's time context, where a
 * context-bound query would replace its window with the page's.
 */
class GroupingSetExpression extends ExpressionInstance<ExprGroupingSetInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  /** The source slot, evaluated against the received context so an overlay reaches a nested query. */
  private readonly from: ExpressionSlot<unknown>;
  /** The source table with its label column checked; the query reads it as {@link GROUPING_SET_SOURCE}. */
  private readonly source = new SwitchedOutput<Table>(this.env.owner);
  private readonly run: AuthoredQueryRun<'@expr/grouping_set'>;
  private input: ExprGroupingSetInput | null = null;
  private grouping: string | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    const overlay = new ScopeOverlay(env.context, new Map([[GROUPING_SET_SOURCE, this.source]]));
    this.run = new AuthoredQueryRun(env.withContext(overlay), '@expr/grouping_set');
  }

  next(input: ExprGroupingSetInput): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<ExprGroupingSetProps>(input);
    const grouping = props.grouping ?? GROUPING_LABEL_COLUMN;
    this.from.set(from);
    if (grouping !== this.grouping) {
      this.source.next(
        this.from.output$.pipe(map((value) => requireGroupingLabel(expectTable(value), grouping))),
      );
      this.output$.next(
        this.run.output$.pipe(
          map((table) => (table.hasColumn(grouping) ? table.drop([grouping]) : table)),
        ),
      );
      this.grouping = grouping;
    }
    this.run.set(input);
    this.input = input;
  }

  dispose(): void {
    this.from.dispose();
    this.run.dispose();
    this.source.complete();
    this.output$.complete();
  }
}

export default GroupingSetExpression;
