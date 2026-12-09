import { ts, type Schema } from '@noemata/tinyschema';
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
import { IN_MEMORY_CHANGES_ANNOTATIONS } from '@noemata/sql/plan/query_plan.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { CHANGE_KINDS, type ChangeKind } from './change_kind.ts';

export type ChangesSeasonality = 'auto' | 'none' | number;

/** The columns the expression appends to the source table. */
export const CHANGES_ANNOTATION_NAMES = IN_MEMORY_CHANGES_ANNOTATIONS;

export type ChangesAnnotationName = (typeof CHANGES_ANNOTATION_NAMES)[number];

type ExprChangesRenames = Partial<Record<ChangesAnnotationName, string>>;

const exprChangesRenamesSchema = ts.exact<ExprChangesRenames>()(
  blocksDocument.def(
    'ExprChangesRenames',
    ts.object(
      Object.fromEntries(
        CHANGES_ANNOTATION_NAMES.map((name) => [name, queryColumnIdentifierTextSchema]),
      ) as Record<ChangesAnnotationName, typeof queryColumnIdentifierTextSchema>,
      {},
    ),
  ),
);

const changeKindSchema = ts.exact<ChangeKind>()(
  blocksDocument.def('ChangeKind', ts.string({ enum: [...CHANGE_KINDS] })),
);

const changesSeasonalitySchema = ts.exact<ChangesSeasonality>()(
  ts.oneOf([ts.string({ enum: ts.enum('auto', 'none') }), ts.number({ minimum: 2 })]),
);

/**
 * The detector's own knobs — shared verbatim by `@expr/changes` and by
 * `@block/plot`'s `changes` annotations, so the two surfaces cannot
 * drift.
 */
export type ChangesDetectorOptions = {
  /**
   * Change kinds to look for (at least one); omit for all of them.
   * Requesting `non_stationary` classifies every boundary against the
   * full step/trend/distribution menu so the verdict's diagnosis is
   * sound; rows of unrequested kinds are then dropped.
   */
  kinds?: ChangeKind[];
  /**
   * Keep changes whose `magnitude` — their size in the series' own
   * standard deviations — is at least this. Default 0.2; `0` reports
   * every significant change however small.
   */
  min_magnitude?: number;
  /** Keep at most this many changes per series, largest first. */
  max_changes?: number;
  /** Minimum points per fitted segment. Default 5. */
  min_segment_size?: number;
  /**
   * Remove a repeating cycle before scanning: `'auto'` (default) finds
   * the dominant period and adjusts only when the cycle explains
   * enough of the variance, `'none'` scans the series as given, or a
   * period in points.
   */
  seasonality?: ChangesSeasonality;
};

export const changesDetectorOptionFields: {
  kinds: Schema<ChangeKind[]>;
  min_magnitude: Schema<number>;
  max_changes: Schema<number>;
  min_segment_size: Schema<number>;
  seasonality: Schema<ChangesSeasonality>;
} = {
  kinds: ts.array(changeKindSchema, { minItems: 1 }),
  min_magnitude: ts.number({ minimum: 0 }),
  max_changes: ts.number({ minimum: 1 }),
  min_segment_size: ts.number({ minimum: 3 }),
  seasonality: changesSeasonalitySchema,
};

/**
 * {@link ChangesDetectorOptions} with every knob {@link Expressible}, so a
 * threshold or kind set can follow a control. The literal shape stays the
 * detector's own (`@block/plot`'s `changes` uses it as-is); this is the
 * expression-side surface, resolved to present values before detection.
 */
type ExpressibleChangesDetectorOptions = {
  [K in keyof ChangesDetectorOptions]: Expressible<NonNullable<ChangesDetectorOptions[K]>>;
};

type ExprChangesInputProps = ExpressibleChangesDetectorOptions & {
  /**
   * The series to scan: a column of the source table, or a SQL value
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
   * Detect per series, one series per distinct combination of these
   * columns (or computed SQL value expressions).
   */
  by?: ExpressibleQueryValueExpressionText[];
  /**
   * Renames for the appended columns, e.g. `{ "kind": "change_kind" }` —
   * the way out when the source table already uses one of their names.
   */
  as?: ExprChangesRenames;
};

const exprChangesInputPropsSchema = ts.exact<ExprChangesInputProps>()(
  blocksDocument.def(
    'ExprChangesInputProps',
    ts.object(
      {
        value: ts.lazy(() => expressibleQueryValueExpressionTextSchema),
        along: ts.lazy(() => expressibleQueryValueExpressionTextSchema),
        by: ts.array(ts.lazy(() => expressibleQueryValueExpressionTextSchema)),
        as: exprChangesRenamesSchema,
        kinds: asExpressibleSchema('ExpressibleChangeKinds', changesDetectorOptionFields.kinds),
        min_magnitude: asExpressibleSchema(
          'ExpressibleChangeMinMagnitude',
          changesDetectorOptionFields.min_magnitude,
        ),
        max_changes: asExpressibleSchema(
          'ExpressibleChangeMaxChanges',
          changesDetectorOptionFields.max_changes,
        ),
        min_segment_size: asExpressibleSchema(
          'ExpressibleChangeMinSegmentSize',
          changesDetectorOptionFields.min_segment_size,
        ),
        seasonality: asExpressibleSchema(
          'ExpressibleChangesSeasonality',
          changesDetectorOptionFields.seasonality,
        ),
      },
      { required: ['value'] },
    ),
  ),
);

export type ExprChangesInput = OperableExpressionInput<ExprChangesInputProps, ExpressibleDataTable>;

const exprChangesInputSchema = ts.exact<ExprChangesInput>()(
  blocksDocument.def(
    'ExprChangesInput',
    operableExpressionInputSchema(
      exprChangesInputPropsSchema,
      ts.lazy(() => expressibleDataTableSchema),
    ),
  ),
);

export type ExprChanges = {
  '@expr/changes': ExprChangesInput;
};

export const exprChangesSchema = ts.exact<ExprChanges>()(
  blocksDocument.def(
    'ExprChanges',
    ts.robject({
      '@expr/changes': exprChangesInputSchema,
    }),
  ),
);

export type ExprChangesOperator = {
  '@expr/changes': ExprChangesInputProps | ExprChangesInput;
};

export const exprChangesOperatorSchema = ts.exact<ExprChangesOperator>()(
  blocksDocument.def(
    'ExprChangesOperator',
    ts.robject({
      '@expr/changes': operatorInputSchema(exprChangesInputPropsSchema, exprChangesInputSchema),
    }),
  ),
);
