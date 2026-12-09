import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleValueSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';

/** A value a {@link ExprCaseCondition} compares with. */
export type ExprCaseScalar = string | number | boolean;

/**
 * A test of the value a `when` branch reads. `equals` and `in` compare with
 * the lookup keys of the value (see `@expr/case`), and `null` holds for a
 * `null` value or no value. `empty` holds for a `null` value, no value, an
 * empty string, a `Table` without rows, an array without items, a `Row`
 * without cells, and a one-cell `Row` or `Table` whose cell is empty. It
 * accepts any table or array.
 */
export type ExprCaseCondition =
  | { equals: ExprCaseScalar }
  | { in: ExprCaseScalar[] }
  | { null: EmptyObject }
  | { empty: EmptyObject }
  | { not: ExprCaseCondition }
  | { all: ExprCaseCondition[] }
  | { any: ExprCaseCondition[] };

/** Selects the result whose key matches the value of `from`. */
export type CaseLookup<R> = {
  /** The expression whose value selects the case. */
  from: Expression;
  /** The result for each lookup key. */
  cases?: Record<string, R>;
  /** The result when the value is `null` or there is no value; defaults to `default`. */
  null?: R;
  /** The result when no key matches, and for no value when `null` is absent. */
  default?: R;
};

/** One branch of a `when` case. */
export type CaseBranch<R> = {
  /** The expression `is` tests; defaults to the `from` of the `when` case. */
  from?: Expression;
  is: ExprCaseCondition;
  then: R;
};

/** Selects the `then` of the first branch whose condition holds. */
export type CaseWhen<R> = {
  /** The expression each branch without its own `from` tests. */
  from?: Expression;
  branches: CaseBranch<R>[];
  /** The result when no branch holds. */
  else?: R;
};

/**
 * A case with results of type `R`. A `lookup` matches the value of `from`
 * against `cases`; a `when` tests its branches in order.
 *
 * The value of a `from` expression is a scalar, a `Row` with one cell, or a
 * `Table` with one column and at most one row. A table without rows has no
 * value. A lookup, `equals`, `in`, or `null` fails when it reads another
 * value. `empty` also accepts any table or array.
 */
export type CaseInput<R> = { lookup: CaseLookup<R> } | { when: CaseWhen<R> };

/**
 * Input for `@expr/case`: a {@link CaseInput} whose results are expressible.
 *
 * @example
 * ```json
 * {
 *   "@expr/case": {
 *     "lookup": {
 *       "from": { "@expr/get": "status" },
 *       "cases": { "ok": "green", "error": "red" },
 *       "default": "gray"
 *     }
 *   }
 * }
 * ```
 */
export type ExprCaseInput<T = unknown> = CaseInput<ExpressibleValue<T>>;

const fromSchema = ts.lazy((): Schema<Expression> => expressionSchema);

/** A nested condition; lazy because the condition schema is recursive. */
const conditionSchema = ts.lazy((): Schema<ExprCaseCondition> => exprCaseConditionSchema);

const scalarSchema = ts.oneOf([ts.string(), ts.number(), ts.boolean()]);

const exprCaseConditionSchema = ts.exact<ExprCaseCondition>()(
  blocksDocument.def(
    'ExprCaseCondition',
    ts.taggedUnion([
      ts.robject({ equals: scalarSchema }, { additionalProperties: false }),
      ts.robject({ in: ts.array(scalarSchema, { minItems: 1 }) }, { additionalProperties: false }),
      ts.robject(
        { null: ts.object({}, { additionalProperties: false }) },
        { additionalProperties: false },
      ),
      ts.robject(
        { empty: ts.object({}, { additionalProperties: false }) },
        { additionalProperties: false },
      ),
      ts.robject({ not: conditionSchema }, { additionalProperties: false }),
      ts.robject(
        {
          all: ts.array(conditionSchema, { minItems: 1 }),
        },
        { additionalProperties: false },
      ),
      ts.robject(
        {
          any: ts.array(conditionSchema, { minItems: 1 }),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

/** The schema of a {@link CaseInput}, with `result` at each result position. */
export function caseInputSchema<TResult>(result: Schema<TResult>) {
  return ts.taggedUnion([
    ts.robject(
      {
        lookup: ts.object(
          {
            from: fromSchema,
            cases: ts.object({}, { minProperties: 1, additionalProperties: result }),
            null: result,
            default: result,
          },
          // `from` and at least one result: a lookup without results renders nothing.
          { required: ['from'], minProperties: 2, additionalProperties: false },
        ),
      },
      { additionalProperties: false },
    ),
    ts.robject(
      {
        when: ts.object(
          {
            from: fromSchema,
            branches: ts.array(
              ts.object(
                { from: fromSchema, is: exprCaseConditionSchema, then: result },
                { required: ['is', 'then'], additionalProperties: false },
              ),
              { minItems: 1 },
            ),
            else: result,
          },
          { required: ['branches'], additionalProperties: false },
        ),
      },
      { additionalProperties: false },
    ),
  ]);
}

const exprCaseInputDefinition = ts.exact<ExprCaseInput>()(
  blocksDocument.def(
    'ExprCaseInput',
    ts.lazy(() => caseInputSchema(expressibleValueSchema)),
  ),
);

/**
 * The input of an `@expr/case` in a position that accepts `branch`: the
 * shared `ExprCaseInput` definition, with `branch` at every result position.
 * An `Expressible<Size>` slot passes its own definition, and every result —
 * including a nested `@expr/case` — is then checked against `Size`.
 *
 * Only the result positions are repeated for each slot, which keeps the
 * generated schema small.
 */
export function exprCaseInputSchema<TBranch>(branch: Schema<TBranch>) {
  return ts.allOf([
    exprCaseInputDefinition,
    ts.object({
      lookup: ts.object({
        cases: ts.object({}, { additionalProperties: branch }),
        null: branch,
        default: branch,
      }),
      when: ts.object({ branches: ts.array(ts.object({ then: branch })), else: branch }),
    }),
  ]);
}

export type ExprCase<T = unknown> = {
  '@expr/case': ExprCaseInput<T>;
};

export const exprCaseSchema = ts.exact<ExprCase>()(
  blocksDocument.def(
    'ExprCase',
    ts.robject({
      '@expr/case': exprCaseInputDefinition,
    }),
  ),
);
