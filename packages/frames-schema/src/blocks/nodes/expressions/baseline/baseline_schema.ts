import { ts } from '@noemata/tinyschema';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import {
  asExpressibleSchema,
  expressibleDataTableSchema,
  expressibleQueryValueExpressionTextSchema,
  type Expressible,
  type ExpressibleDataTable,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** The columns the expression appends to the source table. */
export const BASELINE_APPENDED_NAMES = [
  'expected',
  'band_low',
  'band_high',
  'residual',
  'model',
] as const;

export type BaselineAppendedName = (typeof BASELINE_APPENDED_NAMES)[number];

/**
 * Cycle length for the `cycle` model: `'auto'` finds the dominant
 * period (and needs it to explain enough variance), a named wall-clock
 * cycle or a period in points is honored without that gate.
 */
export type BaselineCyclePeriod = 'auto' | 'hour' | 'day' | 'week' | number;

const baselineCyclePeriodSchema = ts.exact<BaselineCyclePeriod>()(
  ts.oneOf([
    ts.string({ enum: ts.enum('auto', 'hour', 'day', 'week') }),
    ts.number({ minimum: 2 }),
  ]),
);

/**
 * What `expected` is: a repeating cycle's per-phase profile, a robust
 * straight line, or a constant level. `cycle` falls back to `level`
 * when no period passes its gate or the window is too short for one.
 */
export type BaselineModel =
  { cycle: { period?: BaselineCyclePeriod } } | { trend: {} } | { level: {} };

const baselineModelSchema = ts.exact<BaselineModel>()(
  blocksDocument.def(
    'BaselineModel',
    ts.oneOf([
      ts.robject({
        cycle: ts.object({ period: baselineCyclePeriodSchema }),
      }),
      ts.robject({ trend: ts.robject({}) }),
      ts.robject({ level: ts.robject({}) }),
    ]),
  ),
);

type ExprBaselineRenames = Partial<Record<BaselineAppendedName, string>>;

const exprBaselineRenamesSchema = ts.exact<ExprBaselineRenames>()(
  blocksDocument.def(
    'ExprBaselineRenames',
    ts.object(
      Object.fromEntries(
        BASELINE_APPENDED_NAMES.map((name) => [name, queryColumnIdentifierTextSchema]),
      ) as Record<BaselineAppendedName, typeof queryColumnIdentifierTextSchema>,
      {},
    ),
  ),
);

type ExprBaselineInputProps = {
  /**
   * The series to model: a column of the source table, or a SQL value
   * expression (e.g. an aggregate over a view table) computed by the
   * source query — the computed column is named by its SQL text.
   */
  value: ExpressibleQueryValueExpressionText;
  /**
   * Ascending axis (usually time). Defaults to the axis the source
   * table's time context names, then to `_time_bucket` / `_ts`. A SQL
   * value expression is computed like `value`.
   */
  along?: ExpressibleQueryValueExpressionText;
  /**
   * Model per series, one series per distinct combination of these
   * columns (or computed SQL value expressions).
   */
  by?: ExpressibleQueryValueExpressionText[];
  /**
   * Renames for the appended columns, e.g. `{ "expected": "typical" }` —
   * the way out when the source table already uses one of their names.
   */
  as?: ExprBaselineRenames;
  /** The expectation model. Defaults to `{ "cycle": {} }` with `period: "auto"`. */
  model?: Expressible<BaselineModel>;
  /**
   * Corridor half-width, in robust standard deviations of the
   * residuals around the expectation. Default 2.
   */
  band?: Expressible<number>;
};

const exprBaselineInputPropsSchema = ts.exact<ExprBaselineInputProps>()(
  blocksDocument.def(
    'ExprBaselineInputProps',
    ts.object(
      {
        value: ts.lazy(() => expressibleQueryValueExpressionTextSchema),
        along: ts.lazy(() => expressibleQueryValueExpressionTextSchema),
        by: ts.array(ts.lazy(() => expressibleQueryValueExpressionTextSchema)),
        as: exprBaselineRenamesSchema,
        model: asExpressibleSchema('ExpressibleBaselineModel', baselineModelSchema),
        band: asExpressibleSchema('ExpressibleBaselineBand', ts.number({ minimum: 0 })),
      },
      { required: ['value'] },
    ),
  ),
);

export type ExprBaselineInput = OperableExpressionInput<
  ExprBaselineInputProps,
  ExpressibleDataTable
>;

const exprBaselineInputSchema = ts.exact<ExprBaselineInput>()(
  blocksDocument.def(
    'ExprBaselineInput',
    operableExpressionInputSchema(
      exprBaselineInputPropsSchema,
      ts.lazy(() => expressibleDataTableSchema),
    ),
  ),
);

export type ExprBaseline = {
  '@expr/baseline': ExprBaselineInput;
};

export const exprBaselineSchema = ts.exact<ExprBaseline>()(
  blocksDocument.def(
    'ExprBaseline',
    ts.robject({
      '@expr/baseline': exprBaselineInputSchema,
    }),
  ),
);

export type ExprBaselineOperator = {
  '@expr/baseline': ExprBaselineInputProps | ExprBaselineInput;
};

export const exprBaselineOperatorSchema = ts.exact<ExprBaselineOperator>()(
  blocksDocument.def(
    'ExprBaselineOperator',
    ts.robject({
      '@expr/baseline': operatorInputSchema(exprBaselineInputPropsSchema, exprBaselineInputSchema),
    }),
  ),
);
