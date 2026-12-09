import { Column } from '@noemata/table/column.ts';
import { describe } from '@noemata/table/describe.ts';
import type { Table } from '@noemata/table/table.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  Expression,
  ExpressionOperator,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expectTable } from '../../../values/lift.ts';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../runtime/expressions/expression_slot.ts';
import { ExpressionSlotRecord } from '../../runtime/expressions/expression_slot_record.ts';
import type { SourceStream } from '../../runtime/expressions/expression_source.ts';
import { Stages } from '../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../runtime/expressions/switched_output.ts';
import { shallowEqual } from '../../util/shallow_equal.ts';
import { applyOperator } from './apply_operator.ts';

/** Builds the expression that evaluates the entry `name` over the source `from`. */
export type PromoteEntry<TEntry> = (
  entry: TEntry,
  from: Expression,
  name: string,
) => AbstractExpression;

const NO_ENTRIES: Readonly<Record<string, never>> = Object.freeze({});

/** The latest value of every entry of a {@link TableEntrySlots}, by position. */
export interface EntryValues {
  readonly names: readonly string[];
  readonly values: readonly unknown[];
}

/**
 * The source table of a table operator (`@expr/derive`, `@expr/map`,
 * `@expr/merge_map`) and one slot per named entry evaluated over that source.
 *
 * Each entry is promoted to an expression that re-embeds `from`. A promoted
 * expression is rebuilt only when its entry or `from` changes, so the slot of
 * an unchanged entry keeps its instance. `table$` and `entries$` keep their
 * identity; `entries$` follows a new stage only when the entry names change.
 */
export class TableEntrySlots<TEntry> {
  /** The values of `from`, each required to be a table. */
  readonly table$: SourceStream<Table>;
  /** The names of the entries with their latest values. */
  readonly entries$: SwitchedOutput<EntryValues>;
  /** The stages of {@link table$}, {@link entries$}, and the operator that reads them. */
  readonly stages: Stages;
  private readonly from: ExpressionSlot<unknown>;
  private readonly slots: ExpressionSlotRecord<unknown>;
  private readonly promote: PromoteEntry<TEntry>;
  private source: Expression | null = null;
  private entries: Readonly<Record<string, TEntry>> = NO_ENTRIES;
  private promoted: Record<string, AbstractExpression> = Object.create(null);
  private names: readonly string[] | null = null;

  constructor(env: ExpressionEnvironment, promote: PromoteEntry<TEntry>) {
    this.entries$ = new SwitchedOutput<EntryValues>(env.owner);
    this.from = new ExpressionSlot<unknown>(env);
    this.slots = new ExpressionSlotRecord<unknown>(env);
    this.promote = promote;
    this.stages = new Stages(env);
    this.table$ = this.stages.map([this.from], expectTable, { share: 'replay' });
  }

  /** Evaluates `from` and `entries`. */
  set(from: Expression, entries: Readonly<Record<string, TEntry>>): void {
    const sourceChanged = from !== this.source;
    const promoted: Record<string, AbstractExpression> = Object.create(null);
    for (const name in entries) {
      const entry = entries[name];
      promoted[name] =
        !sourceChanged && Object.hasOwn(this.entries, name) && this.entries[name] === entry
          ? this.promoted[name]
          : this.promote(entry, from, name);
    }
    this.from.set(from);
    this.slots.set(promoted);
    this.source = from;
    this.entries = entries;
    this.promoted = promoted;
    // The same names in the same order keep the slot outputs.
    const names = Object.keys(entries);
    const previous = this.names;
    if (previous !== null && shallowEqual(previous, names)) {
      return;
    }
    this.names = names;
    const outputs = this.slots.outputs$;
    this.entries$.next(
      this.stages.map(
        names.map((name) => outputs[name]),
        (...values: unknown[]) => ({ names, values }),
        { share: 'replay' },
      ),
    );
  }

  /** Disposes the source slot, every entry slot, and the stages. */
  dispose(): void {
    this.from.dispose();
    this.slots.dispose();
    this.entries$.complete();
    this.stages.dispose();
  }
}

/**
 * Promotes an entry to a standalone expression with `from` injected. A string
 * becomes `@expr/cel`; an operator has its props lifted into tuple shape
 * alongside the source.
 */
export function promoteToStandalone(
  entry: string | ExpressionOperator,
  from: Expression,
): Expression {
  if (typeof entry === 'string') {
    return { '@expr/cel': [from, { expression: entry }] } as Expression;
  }
  return applyOperator(entry, from);
}

/**
 * Returns `value` when it is a {@link Column}, and otherwise throws a
 * `TypeError` that names the entry, e.g. `@expr/derive: column "x"`.
 */
export function entryColumn(label: string, name: string, value: unknown): Column {
  if (value instanceof Column) {
    return value;
  }
  throw new TypeError(
    `${label} "${name}" expression must return a Column, got ${describe(value)}.`,
  );
}

/** The input of a {@link tableColumnsExpression}: a source and one entry per column. */
export type TableColumnsInput<TEntry> =
  | [Expression, { as: Readonly<Record<string, TEntry>> }]
  | { from: Expression; as: Readonly<Record<string, TEntry>> };

/**
 * Returns an instance class for a table operator that evaluates one column
 * per entry of `as` over the source table and splices the columns into the
 * source with `splice`. An empty `as` emits the source table.
 */
export function tableColumnsExpression<TEntry>(options: {
  /** Names an entry in the error for a value that is not a column, e.g. `@expr/derive: column`. */
  label: string;
  promote: PromoteEntry<TEntry>;
  splice(table: Table, columns: Record<string, { column: Column }>): Table;
}): ExpressionInstanceClass<TableColumnsInput<TEntry>, Table> {
  const { label, promote, splice } = options;
  return class TableColumnsExpression extends ExpressionInstance<TableColumnsInput<TEntry>, Table> {
    readonly output$: SourceStream<Table>;
    private readonly columns: TableEntrySlots<TEntry>;
    private input: TableColumnsInput<TEntry> | null = null;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.columns = new TableEntrySlots(env, promote);
      this.output$ = this.columns.stages.map(
        [this.columns.table$, this.columns.entries$],
        (table, { names, values }) => {
          if (names.length === 0) {
            return table;
          }
          const columns: Record<string, { column: Column }> = {};
          names.forEach((name, index) => {
            columns[name] = { column: entryColumn(label, name, values[index]) };
          });
          return splice(table, columns);
        },
        { share: 'replay' },
      );
    }

    next(input: TableColumnsInput<TEntry>): void {
      if (input === this.input) {
        return;
      }
      const { from, as } = Array.isArray(input) ? { from: input[0], as: input[1].as } : input;
      this.columns.set(from, as);
      this.input = input;
    }

    dispose(): void {
      this.columns.dispose();
    }
  };
}
