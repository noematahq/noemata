import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import {
  queryLimitClauseSchema,
  queryOrderByClauseSchema,
  queryWhereExpressionSchema,
  type QueryLimitClause,
  type QueryOrderByClause,
  type QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  expressibleDataTableSchema,
  type ExpressibleDataTable,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../../schema_documents.ts';
import {
  expressibleChannelSpecSchema,
  type ExpressibleChannelSpec,
} from '../../channel/channel.ts';
import { expressionSchema, type Expression } from '../../../expressions/index.ts';
import {
  expressibleValueComparatorSchema,
  type ExpressibleWorkflowValueComparator,
} from '../../../../../workflows/detection/alert_schema.ts';

/**
 * Annotations for `@block/plot` — external overlays drawn atop the plot's
 * coordinate system. Each entry is one of three variants and runs its own
 * query (or none, when every channel is constant); every row of that query
 * produces one drawn annotation.
 *
 * - `point` — a vertical rule at each row's `x`, with an optional marker.
 * - `range` — a tinted rect between `x1` and `x2`.
 * - `threshold` — a horizontal rule at each row's `at` (a
 *   {@link ExpressibleWorkflowValueComparator}), with optional breach shading; the
 *   comparator shape is reused verbatim from the workflow threshold detector
 *   so an SLO chart and its detector share one vocabulary.
 *
 * The `color` slot admits both a raw channel spec (constant or column) and
 * a palette shorthand `{ severity: … }` that resolves through the
 * `annotation_severity` palette. Annotations contribute no scale info: their
 * marks piggyback on the plot's own scales.
 */

/**
 * The line style for a point rule or a threshold rule, as a resolved value.
 * At authoring time the `line` slot admits any {@link ExpressibleChannelSpec}
 * — a `{ literal }` of one of these three strings, an expression that
 * resolves to one, or a bare column reference whose values are one of these
 * three strings per row.
 */
export type PlotAnnotationLineStyle = 'solid' | 'dashed' | 'dotted';

/** The marker glyph drawn at a point annotation's x, in the strip above the plot. */
export type PlotAnnotationMarkerStyle = 'dot' | 'ring' | 'none';

/**
 * The colour of an annotation. Two authored forms, one field:
 *
 * - A palette shorthand `{ severity: <ExpressibleChannelSpec> }` — resolves
 *   the inner value to a severity name and maps through the
 *   `annotation_severity` palette. A bare column name reads a column of
 *   severity strings for per-row colouring; `{ literal: 'critical' }` pins
 *   the same severity on every row; an expression resolves to either.
 * - A raw {@link ExpressibleChannelSpec} — a CSS colour literal
 *   (`{ literal: '#0af' }`), a column of CSS colours, or an expression.
 *
 * The two arms are disjoint: `{ severity }` is a fresh discriminant object
 * that no arm of `ExpressibleChannelSpec` accepts.
 */
type PlotAnnotationColor = ExpressibleChannelSpec | { severity: ExpressibleChannelSpec };

const plotAnnotationColorSchema = ts.exact<PlotAnnotationColor>()(
  blocksDocument.def(
    'PlotAnnotationColor',
    ts.oneOf([
      expressibleChannelSpecSchema,
      ts.robject({ severity: expressibleChannelSpecSchema }),
    ]),
  ),
);

/**
 * The data block every annotation variant carries — the mark's `from` /
 * `where` / `order_by` / `limit`, following the same rules as a `@block/plot`
 * mark. A `from` is required as soon as any channel names a column; when
 * every channel is a constant the annotation reads no data.
 */
interface PlotAnnotationData {
  from?: ExpressibleDataTable;
  where?: QueryWhereExpression | Expression;
  order_by?: QueryOrderByClause;
  limit?: QueryLimitClause;
}

const plotAnnotationDataFields: {
  from: Definition<ExpressibleDataTable>;
  where: Schema<QueryWhereExpression | Expression>;
  order_by: Definition<QueryOrderByClause>;
  limit: Definition<QueryLimitClause>;
} = {
  from: expressibleDataTableSchema,
  where: ts.oneOf([
    ts.lazy(() => queryWhereExpressionSchema) as Definition<QueryWhereExpression>,
    ts.lazy(() => expressionSchema),
  ]),
  order_by: queryOrderByClauseSchema,
  limit: queryLimitClauseSchema,
};

/**
 * Facet channels on an annotation. An annotation without them repeats in every
 * facet of a faceted plot; binding one confines each row to the facet its
 * value names, as a mark's own facet channel does. A `changes` sugar on a
 * faceted mark sets these so each detected change lands in its own row.
 */
interface PlotAnnotationFacet {
  fx?: ExpressibleChannelSpec;
  fy?: ExpressibleChannelSpec;
}

const plotAnnotationFacetFields: {
  fx: Definition<ExpressibleChannelSpec>;
  fy: Definition<ExpressibleChannelSpec>;
} = {
  fx: expressibleChannelSpecSchema,
  fy: expressibleChannelSpecSchema,
};

/** Common fields across the three annotation variants. */
interface PlotAnnotationCommon extends PlotAnnotationData {
  /** The annotation's colour (palette shorthand or a raw channel). */
  color?: PlotAnnotationColor;
  /**
   * The annotation's caption / tooltip label. A bare string reads as a column
   * of the annotation's source table (`label: 'version'`) — one label per row.
   * `{ literal: '…' }` pins the same caption on every row of the annotation,
   * and is the natural form for a constant threshold (`label: { literal:
   * 'SLO 500 ms' }`). An expression resolves to either.
   */
  label?: ExpressibleChannelSpec;
  /**
   * Body text shown in the hover card, alongside {@link label}. Same
   * column-or-literal semantics as `label`.
   */
  detail?: ExpressibleChannelSpec;
}

const plotAnnotationCommonFields: {
  color: Definition<PlotAnnotationColor>;
  label: Definition<ExpressibleChannelSpec>;
  detail: Definition<ExpressibleChannelSpec>;
} = {
  color: plotAnnotationColorSchema,
  label: expressibleChannelSpecSchema,
  detail: expressibleChannelSpecSchema,
};

const plotAnnotationMarkerStyleSchema = ts.exact<PlotAnnotationMarkerStyle>()(
  blocksDocument.def('PlotAnnotationMarkerStyle', ts.string(['dot', 'ring', 'none'])),
);

/** A vertical rule at each row's `x`, with an optional marker above the plot. */
interface PlotPointAnnotation extends PlotAnnotationCommon, PlotAnnotationFacet {
  x: ExpressibleChannelSpec;
  /**
   * Rule line style — `'solid'` / `'dashed'` / `'dotted'`. As an
   * {@link ExpressibleChannelSpec}: `{ literal: 'dashed' }` for a constant,
   * a bare column name for per-row values, or an expression producing one
   * of the three strings.
   */
  line?: ExpressibleChannelSpec;
  marker?: PlotAnnotationMarkerStyle;
}

/** A tinted rect from each row's `x1` to its `x2`, spanning the plot's height. */
interface PlotRangeAnnotation extends PlotAnnotationCommon, PlotAnnotationFacet {
  x1: ExpressibleChannelSpec;
  x2: ExpressibleChannelSpec;
  /** Fill opacity for the band (0..1). Defaults to 0.07. */
  fill_opacity?: number;
}

/**
 * A horizontal threshold with optional breach shading. The comparator matches
 * the workflow threshold detector's shape ({@link ExpressibleWorkflowValueComparator}):
 *
 * - `{ above: y }` — one rule at `y`; breach region is above the rule.
 * - `{ below: y }` — mirror.
 * - `{ between: [y1, y2] }` — two rules; breach region is inside the band.
 * - `{ outside: [y1, y2] }` — two rules; breach region is outside the band.
 *
 * `at` also accepts an expression that resolves to a comparator. A comparator
 * that resolves to null, or whose operand resolves to null, draws nothing.
 */
interface PlotThresholdAnnotation extends PlotAnnotationCommon {
  at: ExpressibleWorkflowValueComparator;
  /** @see {@link PlotPointAnnotation.line} */
  line?: ExpressibleChannelSpec;
  /** Fill opacity for the breach region (0..1). Defaults to 0 (no fill). */
  breach_opacity?: number;
}

const plotPointAnnotationSchema = blocksDocument.def(
  'PlotPointAnnotation',
  ts.object(
    {
      point: ts.object(
        {
          ...plotAnnotationDataFields,
          ...plotAnnotationCommonFields,
          ...plotAnnotationFacetFields,
          x: expressibleChannelSpecSchema,
          line: expressibleChannelSpecSchema,
          marker: plotAnnotationMarkerStyleSchema,
        },
        { required: ['x'], unevaluatedProperties: false },
      ),
    },
    { required: ['point'], additionalProperties: false },
  ),
);

const plotRangeAnnotationSchema = blocksDocument.def(
  'PlotRangeAnnotation',
  ts.object(
    {
      range: ts.object(
        {
          ...plotAnnotationDataFields,
          ...plotAnnotationCommonFields,
          ...plotAnnotationFacetFields,
          x1: expressibleChannelSpecSchema,
          x2: expressibleChannelSpecSchema,
          fill_opacity: ts.number({ minimum: 0, maximum: 1 }),
        },
        { required: ['x1', 'x2'], unevaluatedProperties: false },
      ),
    },
    { required: ['range'], additionalProperties: false },
  ),
);

const plotThresholdAnnotationSchema = blocksDocument.def(
  'PlotThresholdAnnotation',
  ts.object(
    {
      threshold: ts.object(
        {
          ...plotAnnotationDataFields,
          ...plotAnnotationCommonFields,
          at: expressibleValueComparatorSchema,
          line: expressibleChannelSpecSchema,
          breach_opacity: ts.number({ minimum: 0, maximum: 1 }),
        },
        { required: ['at'], unevaluatedProperties: false },
      ),
    },
    { required: ['threshold'], additionalProperties: false },
  ),
);

export type PlotAnnotation =
  | { point: PlotPointAnnotation }
  | { range: PlotRangeAnnotation }
  | { threshold: PlotThresholdAnnotation };

const plotAnnotationSchema = ts.exact<PlotAnnotation>()(
  blocksDocument.def(
    'PlotAnnotation',
    ts.taggedUnion([
      plotPointAnnotationSchema,
      plotRangeAnnotationSchema,
      plotThresholdAnnotationSchema,
    ]),
  ),
);

/**
 * Fields authored at the whole-plot position that carry annotations. Added
 * to a single-mark plot's outer wrapper and to `PlotMultiPlot`; not carried
 * on `calendar` (a calendar has no continuous time axis to overlay).
 */
export interface PlotAnnotationsField {
  annotations?: PlotAnnotation[];
}

export const plotAnnotationsSchemaFields: {
  annotations: Schema<PlotAnnotation[]>;
} = {
  annotations: ts.array(plotAnnotationSchema),
};

/**
 * The annotations mixin as an object schema — one `ts.allOf` clause added to
 * each mark variant that admits annotations, and to `PlotMultiPlot`. Not on
 * `calendar`, so its authored surface simply lacks the field.
 */
export const plotAnnotationsSchema: Definition<PlotAnnotationsField> =
  ts.exact<PlotAnnotationsField>()(
    blocksDocument.def('PlotAnnotationsField', ts.object(plotAnnotationsSchemaFields)),
  );
