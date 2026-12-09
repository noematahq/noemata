import type { Column as ArrowColumn, DataType } from '@uwdata/flechette';
import { Type } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { buildInferredColumn } from '@noemata/table/build_inferred_column.ts';
import { Column } from '@noemata/table/column.ts';
import { resolveCodecSpec } from '@noemata/table/value_codec.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CompiledCELExpression } from './compile.ts';
import type { AggregateBinding } from './extract_aggregates.ts';
import { celSchemaFromTable, contextValueMap } from './schema_from_table.ts';
import type { CELContextVar } from './schema.ts';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Run a compiled CEL expression against a source table, returning the
 * resulting per-row {@link Column}. Centralizes the
 * `check → bind → evaluate → build` pipeline so consumers (filter /
 * derive / map / `@expr/cel`) share one path.
 *
 * The returned column has length `arrow.numRows` and a concrete type
 * — either statically resolved by `compiled.check(schema)` or
 * inferred from runtime values at the column-build boundary (including
 * native nested `List` / `Struct` types for structured results).
 *
 * Null handling is Policy A (SQL-aligned three-valued logic):
 * - Arithmetic / comparison: any null operand → null.
 * - `==` / `!=`: null operand → null. CEL's spec defines
 *   `null == null → true`; we deliberately diverge so users have a
 *   single, predictable null-existence escape hatch (`is_null(x)` —
 *   SQL `IS NULL`). Without this, `col == null` would silently
 *   become a probe instead of always-null, splitting equality
 *   semantics between literal-null and column-null operands.
 * - `&&` / `||`: three-valued; `null && false → false`,
 *   `null || true → true`, anything else with a null operand → null.
 * - `!_`: null propagates.
 * - Unary `-_`: numeric operand → negated number; null operand →
 *   null; any other type throws {@link CELTypeError}.
 * - Ternary condition `?:`: null treated as false (else branch),
 *   matching SQL's `CASE WHEN null THEN A ELSE B → B`. Pairs with
 *   Policy A's "filter context treats null as false" rule.
 * - `coalesce` / `if_else`: lazy — `b` (or the chosen branch) is
 *   only evaluated when needed, matching CEL ternary semantics.
 * - Member / index access on a null base: null propagates.
 */
export function evaluateCELColumn(
  compiled: CompiledCELExpression,
  table: Table,
  contextValues?: Readonly<Record<string, CELContextVar>>,
): Column {
  const schema = celSchemaFromTable(table, contextValues);
  const checked = compiled.check(schema);
  const inputs = collectInputs(table, checked.referencedColumns);
  const column = runRows(checked, inputs, contextValueMap(contextValues), table.numRows);
  return new Column(column);
}

/**
 * Bind referenced columns through the Noemata {@link Column} boundary
 * (not `table.toArrow()`), so codec columns yield their decoded values
 * and all materialization stays under our control; codec-less columns
 * pass straight through to Arrow. The CEL type schema types codec
 * columns `DYN` (see `celSchemaFromTable`); an opaque codec column
 * (no encoded form — a nested-table column) is refused here.
 */
function collectInputs(table: Table, referenced: ReadonlySet<string>): Record<string, Column> {
  const inputs: Record<string, Column> = {};
  for (const ref of referenced) {
    const col = table.getChild(ref);
    // An opaque codec column (no encoded form) decodes to Table instances,
    // which CEL cannot represent — evaluation would silently collapse them
    // to their wrapper fields. Refuse with the remedy instead.
    if (col.meta.codec && !resolveCodecSpec(col.meta.codec).codec.encode) {
      throw new Error(
        `CEL: column "${ref}" holds nested tables and cannot be used in a CEL expression — ` +
          `unnest it first`,
      );
    }
    inputs[ref] = col;
  }
  return inputs;
}

/**
 * Iterate `numRows` rows, calling `checked.evaluate(ctx)` per row,
 * and pack the results into an Arrow column of `checked.outputType`.
 *
 * The Arrow `Null` type forces every cell to null on build; that's
 * useful when the static type really is null, but our `dyn → nullType`
 * mapping uses it as "type only knowable at run time." Detect that
 * case and let {@link buildInferredColumn} pick a concrete type from
 * the actual runtime values.
 */
function runRows(
  checked: CompiledCELExpression & { outputType: DataType },
  inputs: Readonly<Record<string, Column>>,
  contextValues: Record<string, unknown> | undefined,
  numRows: number,
): ArrowColumn<unknown> {
  const buildType = checked.outputType.typeId === Type.Null ? undefined : checked.outputType;
  const referenced = Object.keys(inputs);

  // Pre-bind a getter per referenced column so the inner loop avoids a
  // per-row `inputs[name]` string lookup. `raw` returns the logical
  // (decoded) value for codec columns, the raw Arrow value otherwise.
  const getters = referenced.map((name) => {
    const col = inputs[name]!;
    return (i: number, ctx: Record<string, unknown>) => {
      ctx[name] = col.raw(i);
    };
  });

  // Single shared ctx mutated per row — saves an object allocation
  // per row vs. `{ ...baseCtx, ...row }`. Context-variable values
  // are written once up front; column cells overwrite per row.
  const ctx: Record<string, unknown> = {};
  if (contextValues) {
    for (const name of Object.keys(contextValues)) {
      ctx[name] = contextValues[name];
    }
  }

  // Fold each aggregate to a scalar once, then bind it under its synthetic
  // id so the per-row closure reads it like any other context value. The
  // fold reuses the row loop's column getters.
  if (checked.aggregates.length > 0) {
    foldAggregates(checked.aggregates, getters, ctx, numRows);
  }

  const out: unknown[] = new Array(numRows);
  for (let i = 0; i < numRows; i += 1) {
    for (let g = 0; g < getters.length; g += 1) {
      getters[g](i, ctx);
    }
    out[i] = checked.evaluate(ctx);
  }

  if (buildType === undefined) {
    return buildInferredColumn(out);
  }
  normalizeForType(out, buildType);
  return columnFromArrayWithBigIntExtraction(out, buildType);
}

/**
 * Coerce a values array in-place so every cell matches the JS shape
 * Flechette's builder expects for `type`. Resolves the common
 * `bigint`↔`number` mix from blending CEL integer literals (bigint)
 * with Arrow numeric column cells (number) — the static type is
 * correct but the runtime cells aren't yet uniform.
 */
function normalizeForType(values: unknown[], type: DataType): void {
  if (type.typeId === Type.Int) {
    const bitWidth = (type as { bitWidth?: number }).bitWidth ?? 64;
    if (bitWidth >= 64) {
      for (let i = 0; i < values.length; i += 1) {
        const v = values[i];
        if (typeof v === 'number') values[i] = BigInt(Math.trunc(v));
      }
    } else {
      for (let i = 0; i < values.length; i += 1) {
        const v = values[i];
        if (typeof v === 'bigint' && v >= -MAX_SAFE_BIGINT && v <= MAX_SAFE_BIGINT) {
          values[i] = Number(v);
        }
      }
    }
    return;
  }
  if (type.typeId === Type.Float) {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (typeof v === 'bigint') values[i] = Number(v);
    }
    return;
  }
}

/**
 * Fold each aggregate to a single scalar and bind it under its synthetic
 * id in `ctx`. Global reduction: one pass over all rows feeds every
 * aggregator (so `mean(x) + mean(y)` costs a single scan), reusing the
 * row loop's column getters to populate `ctx` per row.
 */
function foldAggregates(
  aggregates: readonly AggregateBinding[],
  getters: ReadonlyArray<(i: number, ctx: Record<string, unknown>) => void>,
  ctx: Record<string, unknown>,
  numRows: number,
): void {
  const states: unknown[] = aggregates.map((binding) => binding.aggregator.init());
  for (let i = 0; i < numRows; i += 1) {
    for (let g = 0; g < getters.length; g += 1) {
      getters[g](i, ctx);
    }
    for (let a = 0; a < aggregates.length; a += 1) {
      const { aggregator, arg } = aggregates[a];
      states[a] = aggregator.step(states[a], coerceAggregatorInput(arg(ctx), aggregator.inputType));
    }
  }
  for (let a = 0; a < aggregates.length; a += 1) {
    ctx[aggregates[a].id] = aggregates[a].aggregator.finalize(states[a]) ?? null;
  }
}

/**
 * Coerce a folded argument value to the shape the aggregator's `step`
 * expects. CEL integer cells arrive as `bigint`; float-input aggregators
 * (`mean`, `sum`, …) want `number`. Other values pass through, and `null`
 * is left for the aggregator's null-skip.
 */
function coerceAggregatorInput(value: unknown, inputType: DataType): unknown {
  if (typeof value === 'bigint' && inputType.typeId === Type.Float) {
    return Number(value);
  }
  return value;
}
