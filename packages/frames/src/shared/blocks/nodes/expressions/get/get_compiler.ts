import { map, ReplaySubject, Subject, type Observable } from 'rxjs';
import { Table } from '@noemata/table/table.ts';
import { Row } from '@noemata/table/row.ts';
import type { ExprGetInput } from '@noemata/frames-schema/blocks/nodes/expressions/get/get_schema.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';

/**
 * Reads a path segment from a table column, row cell, map entry, or object
 * property. Returns `undefined` when the value or segment is missing.
 */
function step(value: unknown, segment: string): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (value instanceof Table) {
    const column = value.tryGetChild(segment);
    if (!column) {
      return undefined;
    }
    if (column.length === 1) {
      return column.raw(0);
    }
    return column.toArray();
  }
  if (value instanceof Row) {
    return value.tryGet(segment);
  }
  if (value instanceof Map) {
    return value.get(segment);
  }
  if (typeof value === 'object') {
    return (value as Record<string, unknown>)[segment];
  }
  return undefined;
}

/** The value at `path` of `value`, read with {@link step}. */
function walk(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    current = step(current, segment);
  }
  return current;
}

/** The `from` slot of an `{ from, path }` input and its value at the path. */
interface FromStage {
  slot: ExpressionSlot<unknown>;
  path$: ReplaySubject<string[]>;
  output$: Observable<unknown>;
  stages: Stages;
}

/**
 * `@expr/get`.
 *
 * A string input names a top-level context value and an optional dot-separated
 * path. The top-level segment is looked up with `context.value$()`; remaining
 * segments are read from each emitted value.
 * An `{ from, path }` input applies `path` to each value of the `from`
 * expression, or returns those values without a path.
 *
 * @example
 * ```json
 * { "@expr/get": "totals.TotalCost" }
 * ```
 *
 * If `totals` resolves to a single-row `Table`, this returns the
 * `TotalCost` cell as a scalar. For multi-row tables, the column is
 * returned as an array.
 *
 * Without a path, `output$` of a string input is the context stream itself
 * when that stream is a `Subject`, so callers can write through it.
 */
class GetExpression extends ExpressionInstance<ExprGetInput, unknown> {
  private readonly switched = new SwitchedOutput<unknown>(this.env.owner);
  private input: ExprGetInput | null = null;
  /** The context stream when the input is a string without a path, or `null`. */
  private direct: Observable<unknown> | null = null;
  /** The `from` slot and its walked output; created for the first `{ from }` input. */
  private from: FromStage | null = null;

  get output$(): Observable<unknown> {
    return this.direct instanceof Subject ? this.direct : this.switched;
  }

  next(input: ExprGetInput): void {
    if (input === this.input) {
      return;
    }
    if (typeof input === 'string') {
      this.disposeFrom();
      const [topLevel, ...rest] = input.split('.');
      const value$ = this.env.context.value$(topLevel);
      this.direct = rest.length === 0 ? value$ : null;
      this.switched.next(
        rest.length === 0 ? value$ : value$.pipe(map((value) => walk(value, rest))),
      );
    } else {
      this.direct = null;
      const from = this.fromStage();
      from.slot.set(input.from);
      const previous = this.input;
      if (previous === null || typeof previous === 'string' || input.path !== previous.path) {
        from.path$.next(input.path === undefined ? [] : input.path.split('.'));
      }
      this.switched.next(from.output$);
    }
    this.input = input;
  }

  dispose(): void {
    this.disposeFrom();
    this.switched.complete();
  }

  private fromStage(): FromStage {
    if (this.from === null) {
      const slot = new ExpressionSlot<unknown>(this.env);
      const stages = new Stages(this.env);
      const path$ = new ReplaySubject<string[]>(1);
      const output$ = stages.map([path$, slot], (path, value) => walk(value, path), {
        share: 'replay',
      });
      this.from = { slot, path$, output$, stages };
    }
    return this.from;
  }

  private disposeFrom(): void {
    if (this.from !== null) {
      this.from.slot.dispose();
      this.from.path$.complete();
      this.from.stages.dispose();
      this.from = null;
    }
  }
}

export default GetExpression;
