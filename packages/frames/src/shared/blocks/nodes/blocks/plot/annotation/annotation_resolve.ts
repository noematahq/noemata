import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  QueryLimitClause,
  QueryOrderByClause,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ValueComparator } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  PlotAnnotation,
  PlotAnnotationMarkerStyle,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import {
  applyRebuilt,
  collectKeys,
  useResolvedExpressions,
} from '../../../../runtime/hooks/use_resolved_expressions.ts';

/**
 * A resolved annotation carries the same shape the schema describes, with the
 * expressible positions substituted for the literals they resolve to. `from`,
 * `where`, `order_by` and `limit` stay authored: `from` is the data source
 * itself and is compiled by the query builder; `where` rides into the
 * structured query the builder emits, whose own walk lifts it out.
 */

/**
 * Resolved colour. Two forms after resolution:
 *
 * - A raw {@link ChannelSpec} — a `{ literal }` CSS colour or a bare column
 *   name whose values are CSS colours.
 * - The palette shorthand `{ severity: ChannelSpec }` — a `{ literal }`
 *   severity name (constant palette lookup) or a bare column name whose
 *   values are severity names (per-row palette lookup at lowering time).
 */
export type ResolvedPlotAnnotationColor = ChannelSpec | { severity: ChannelSpec };

export interface ResolvedPlotAnnotationCommon {
  from?: ExpressibleDataTable;
  where?: QueryWhereExpression | Expression;
  order_by?: QueryOrderByClause;
  limit?: QueryLimitClause;
  color?: ResolvedPlotAnnotationColor;
  /** Bare string = column name; `{ literal }` = pinned constant. */
  label?: ChannelSpec;
  /** Same channel semantics as {@link label}. */
  detail?: ChannelSpec;
}

/** Resolved facet channels — see {@link PlotAnnotationFacet}. */
export interface ResolvedPlotAnnotationFacet {
  fx?: ChannelSpec;
  fy?: ChannelSpec;
}

export interface ResolvedPlotPointAnnotation
  extends ResolvedPlotAnnotationCommon, ResolvedPlotAnnotationFacet {
  x: ChannelSpec;
  /** Bare string = column name; `{ literal }` = constant style. */
  line?: ChannelSpec;
  marker?: PlotAnnotationMarkerStyle;
}

export interface ResolvedPlotRangeAnnotation
  extends ResolvedPlotAnnotationCommon, ResolvedPlotAnnotationFacet {
  x1: ChannelSpec;
  x2: ChannelSpec;
  fill_opacity?: number;
}

export interface ResolvedPlotThresholdAnnotation extends ResolvedPlotAnnotationCommon {
  /** `null`, or a `null` operand, when the authored expression resolved to no value. */
  at: ValueComparator<number | null> | null;
  /** @see {@link ResolvedPlotPointAnnotation.line} */
  line?: ChannelSpec;
  breach_opacity?: number;
}

export type ResolvedPlotAnnotation =
  | { point: ResolvedPlotPointAnnotation }
  | { range: ResolvedPlotRangeAnnotation }
  | { threshold: ResolvedPlotThresholdAnnotation };

type PlotAnnotationType = 'point' | 'range' | 'threshold';

/** Keys resolved per annotation variant. Others (`marker`, opacities) are literal by schema; `from` / `where` stay authored. */
const RESOLVED_KEYS_BY_TYPE: Record<PlotAnnotationType, readonly string[]> = {
  point: ['x', 'fx', 'fy', 'color', 'label', 'detail', 'line'],
  range: ['x1', 'x2', 'fx', 'fy', 'color', 'label', 'detail'],
  threshold: ['at', 'color', 'label', 'detail', 'line'],
};

/**
 * Substitute every embedded `@expr/*` inside each annotation for the literal
 * it resolves to. Paths are prefixed by the annotation's index so an error
 * points at one position (`annotations.2.color.severity`).
 *
 * Every expression across every annotation is batched into one
 * {@link useResolvedExpressions} pass, so the reducer takes at most one
 * suspension here — no per-annotation `useAsyncValue`.
 */
export function useResolvedAnnotations(
  annotations: readonly PlotAnnotation[] | undefined,
): ResolvedPlotAnnotation[] {
  return useResolvedExpressions(
    (collect) => {
      if (annotations === undefined || annotations.length === 0) {
        return () => [];
      }
      const plans = annotations.map((annotation, index) => {
        const { type, value } = fromExternalVariant(annotation) as unknown as {
          type: PlotAnnotationType;
          value: Record<string, unknown>;
        };
        return {
          type,
          value,
          rebuilders: collectKeys(
            collect,
            value,
            RESOLVED_KEYS_BY_TYPE[type] as readonly (keyof typeof value & string)[],
            `annotations.${index}.`,
          ),
        };
      });
      return (resolved) =>
        plans.map(({ type, value, rebuilders }) => {
          const fields = applyRebuilt(value, rebuilders, resolved);
          return { [type]: fields } as unknown as ResolvedPlotAnnotation;
        });
    },
    [annotations],
  );
}
