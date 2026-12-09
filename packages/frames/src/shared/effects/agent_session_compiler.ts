import { columnFromArray, utf8 } from '@uwdata/flechette';
import { combineLatest, first, map, of, switchMap } from 'rxjs';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  normalizeAgentSessionInput,
  type AgentSessionInput,
} from '@noemata/frames-schema/effects/agent_session_schema.ts';
import { Column } from '@noemata/table/column.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import type { Table } from '@noemata/table/table.ts';
import { applyOperator } from '../blocks/nodes/expressions/apply_operator.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { KeyedSlots } from '../blocks/util/keyed_slots.ts';
import { runAbortable } from '../blocks/util/run_abortable.ts';
import { expectTable } from '../values/lift.ts';
import { AgentSessionEffectError } from './agent_session_errors.ts';
import type { AgentSessionStart } from './agent_session_service.ts';
import { effectSourceExpression } from './effect_source_expression.ts';
import { isInvocationOperator } from './invocation_operator.ts';
import { triggerContextValue$ } from './trigger_context_value.ts';

/** The column that holds the ID of the session started for each row. */
const SESSION_ID_COLUMN = 'session_id';

/**
 * `@expr/agent_session` starts one agent session per row of its input table
 * and returns the table with a `session_id` column. It resolves when every
 * first prompt is queued and does not wait for a turn. A failure for any row
 * fails the expression. An empty table starts no session.
 */
class AgentSessionExpression extends ExpressionInstance<AgentSessionInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  /** The source, prompt, and title values, one slot each. */
  private readonly values: KeyedSlots;
  private input: AgentSessionInput | null = null;
  /**
   * The session IDs of the current input. Failures are retained as well as
   * successes: resubscription must not queue the prompts again.
   */
  private execution: Promise<string[]> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.values = new KeyedSlots(env);
  }

  next(input: AgentSessionInput): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    this.execution = null;
    const { from, driver, settings } = normalizeAgentSessionInput(input);
    this.output$.next(
      combineLatest([
        triggerContextValue$('@expr/agent_session', this.env.context),
        this.values.evaluate('from', effectSourceExpression(from)),
      ]).pipe(
        first(),
        switchMap(([trigger, source]) => {
          trigger.signal.throwIfAborted();
          const table = expectTable(source);
          if (table.hasColumn(SESSION_ID_COLUMN)) {
            throw new AgentSessionEffectError('session_id_column');
          }
          // `@expr/from_rows` over `[{}]` has no columns and therefore no rows.
          if (table.numCols === 0) {
            throw new AgentSessionEffectError('columns');
          }
          if (table.numRows === 0) {
            return of(withSessionIDs(table, []));
          }
          // Reuse the resolved table so evaluating a prompt does not reevaluate the source.
          const rows: Expression = { '@expr/literal': table };
          return combineLatest([
            this.values.evaluate('prompt', rowExpression(settings.prompt, rows)),
            this.values.evaluate('title', rowExpression(settings.title ?? null, rows)),
          ]).pipe(
            first(),
            switchMap(([prompt, title]) => {
              const sessions = sessionStarts(prompt, title, table.numRows);
              return runAbortable(
                (signal) =>
                  (this.execution ??= trigger.agentSessions(
                    {
                      driver,
                      model: settings.model ?? null,
                      effort: settings.effort ?? null,
                      sessions,
                    },
                    trigger,
                    AbortSignal.any([signal, trigger.signal]),
                  )),
              );
            }),
            map((sessionIDs) => withSessionIDs(table, sessionIDs)),
          );
        }),
        abortableShareReplay(),
      ),
    );
  }

  dispose(): void {
    this.values.dispose();
    this.output$.complete();
  }
}

/**
 * Applies an invocation operator without its own source, such as
 * `@expr/handlebars`, to the input table. Other expressions are evaluated as
 * written.
 */
function rowExpression(value: unknown, rows: Expression): Expression {
  const expression = asExpression(value);
  return isInvocationOperator(expression) ? applyOperator(expression, rows) : expression;
}

/** The values of `value` by row: a column's cells, or the one value for every row. */
function rowValues(value: unknown, rows: number): readonly unknown[] {
  if (value instanceof Column) {
    if (value.length !== rows) {
      throw new AgentSessionEffectError('rows');
    }
    return Array.from(value.toArray());
  }
  const cell: unknown = value instanceof Scalar ? value.value : value;
  return Array.from({ length: rows }, () => cell);
}

/** Validates the prompt and title of every row. An empty title counts as absent. */
function sessionStarts(prompt: unknown, title: unknown, rows: number): AgentSessionStart[] {
  const prompts = rowValues(prompt, rows);
  const titles = rowValues(title, rows);
  return prompts.map((text, row) => {
    if (typeof text !== 'string' || text.trim() === '') {
      throw new AgentSessionEffectError('prompt', { row });
    }
    const rowTitle = titles[row] ?? null;
    if (rowTitle !== null && typeof rowTitle !== 'string') {
      throw new AgentSessionEffectError('title', { row });
    }
    return { prompt: text, title: rowTitle?.trim() || null };
  });
}

function withSessionIDs(table: Table, sessionIDs: readonly string[]): Table {
  return table.derive({
    [SESSION_ID_COLUMN]: { column: new Column(columnFromArray([...sessionIDs], utf8())) },
  });
}

export { AgentSessionExpression as agentSessionCompiler };
