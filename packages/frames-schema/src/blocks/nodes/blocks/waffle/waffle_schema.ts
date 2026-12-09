import { ts } from '@noemata/tinyschema';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import {
  expressibleBooleanSchema,
  type ExpressibleBoolean,
  expressibleDataTableSchema,
  type ExpressibleDataTable,
  expressibleNumberSchema,
  type ExpressibleNumber,
  expressibleQueryValueExpressionTextSchema,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
// Import `row_trigger.ts` before `viz_empty.ts` so this entry module reaches the
// block schemas through `link_schema.ts` before `expressible_block.ts`
// initializes.
import {
  expressibleRowTriggerSchema,
  type ExpressibleRowTrigger,
} from '@noemata/frames-schema/blocks/nodes/row_trigger.ts';
import {
  vizEmptySchema,
  type VizEmpty,
} from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { HierarchyColorScale } from '../hierarchy/hierarchy_color_scale.ts';
import { hierarchyColorScaleSchema } from '../hierarchy/hierarchy_color_scale.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';

/** Cell shape of a waffle map. `square` packs a plain grid; `hex` a pointy-top hex lattice. */
export type WaffleShape = 'square' | 'hex';

const waffleShapeSchema = ts.exact<WaffleShape>()(
  blocksDocument.def('WaffleShape', ts.string(['square', 'hex'])),
);

/**
 * Scales for `@block/waffle`, mirroring `@block/plot`'s `scales` bag. A waffle
 * map has no positional axes, so `color` is the only scale it carries: it
 * drives the cell fill, and the cell outline derives from it.
 */
interface WaffleScales {
  color?: HierarchyColorScale;
}

const waffleScalesSchema = ts.exact<WaffleScales>()(
  blocksDocument.def(
    'WaffleScales',
    ts.object({ color: hierarchyColorScaleSchema }, { additionalProperties: false }),
  ),
);

/** Where a partial `fill` grows from: a bottom-up level, or a centred shape scaled by the share. */
export type WaffleFillOrigin = 'bottom' | 'center';

const waffleFillOriginSchema = ts.exact<WaffleFillOrigin>()(
  blocksDocument.def('WaffleFillOrigin', ts.string(['bottom', 'center'])),
);

/**
 * The share that partially fills each cell: a column with a value in `[0, 1]`,
 * or that column plus the `origin` the fill grows from.
 *
 * The object form exists only to carry `origin`, which is why it is required
 * there — a bare column and `{ expression }` would otherwise be two spellings of
 * one thing. Nesting it also makes the dependency structural: there is no way to
 * position a fill without having one.
 *
 * `origin`, not `from`: every other `from` in the authored surface names a data
 * source, and a fill has none to name.
 */
type WaffleFill =
  | ExpressibleQueryValueExpressionText
  | { expression: ExpressibleQueryValueExpressionText; origin: WaffleFillOrigin };

const waffleFillSchema = ts.exact<WaffleFill>()(
  blocksDocument.def(
    'WaffleFill',
    ts.oneOf([
      expressibleQueryValueExpressionTextSchema,
      ts.robject(
        { expression: expressibleQueryValueExpressionTextSchema, origin: waffleFillOriginSchema },
        { additionalProperties: false },
      ),
    ]),
  ),
);

/** {@link WaffleFill} once its column expression is the name it resolves to. */
export type ResolvedWaffleFill =
  QueryValueExpressionText | { expression: QueryValueExpressionText; origin: WaffleFillOrigin };

/** The column and growth origin a {@link WaffleFill} resolves to. */
export function normalizeWaffleFill(fill: ResolvedWaffleFill | undefined): {
  column: string | undefined;
  origin: WaffleFillOrigin;
} {
  if (fill === undefined) {
    return { column: undefined, origin: 'bottom' };
  }
  return typeof fill === 'string'
    ? { column: fill, origin: 'bottom' }
    : { column: fill.expression, origin: fill.origin };
}

/** Props for `@block/waffle`. */
export interface BlockWaffleProps extends VizProps {
  /** Data source — one row per entity (one cell each). */
  from: ExpressibleDataTable;
  /**
   * Column identifying the entity behind each cell. Duplicate
   * (`group`, `entity`) pairs are an authoring error — aggregate in the query.
   * Also the default cell label.
   */
  entity: ExpressibleQueryValueExpressionText;
  /** Optional dimension partitioning cells into labeled sections. */
  group?: ExpressibleQueryValueExpressionText;
  /** Optional display-label column; defaults to `entity`. */
  label?: ExpressibleQueryValueExpressionText;
  /**
   * Column driving the cell fill colour — numeric (continuous or binned ramp)
   * or categorical. When omitted, cells are coloured by their `group`.
   */
  color?: ExpressibleQueryValueExpressionText;
  /**
   * Column with a share in `[0, 1]`: the cell's interior fills to that
   * fraction (values are clamped) in the cell's colour, inside an outline of
   * the same colour. When omitted — or `null` for a row — the cell renders
   * solid. Shown as a percentage in the tooltip.
   */
  fill?: WaffleFill;
  /** Colour scale for the `color` channel, carrying its `format`. See {@link WaffleScales}. */
  scales?: WaffleScales;
  /** Cell shape. Defaults to `hex`. See {@link WaffleShape}. */
  shape?: WaffleShape;
  /** Distance between cells in px. Defaults to 0 — a contiguous honeycomb/grid. */
  cell_gap?: ExpressibleNumber;
  /**
   * Cap on rendered cells (default 500), applied after sorting — the hottest
   * cells stay. When rows exceed it, a footer reports "Showing N of M".
   */
  limit?: ExpressibleNumber;
  /**
   * What activating a cell does: `click` opens a triggerable with the cell's
   * row fields in scope, `link` makes the cell a real anchor resolved against
   * its row, and `peek` does both. See {@link ExpressibleRowTrigger}.
   */
  cell_trigger?: ExpressibleRowTrigger;
  /**
   * What activating a group label does, with the same arms as `cell_trigger`.
   * The trigger resolves against the group's first cell row, so read only
   * fields whose value is the same across the group, such as the `group`
   * column itself.
   */
  group_trigger?: ExpressibleRowTrigger;
  /** Empty state when the result has zero rows. See {@link VizEmpty}. */
  empty?: VizEmpty;
  /** Whether to show the legend above the map. Defaults to `true`. */
  legend?: ExpressibleBoolean;
}

export type BlockWaffleInput = BlockWaffleProps;

const blockWaffleInputSchema = ts.exact<BlockWaffleInput>()(
  blocksDocument.def(
    'BlockWaffleInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            entity: expressibleQueryValueExpressionTextSchema,
            group: expressibleQueryValueExpressionTextSchema,
            label: expressibleQueryValueExpressionTextSchema,
            color: expressibleQueryValueExpressionTextSchema,
            fill: waffleFillSchema,
            scales: waffleScalesSchema,
            shape: waffleShapeSchema,
            cell_gap: expressibleNumberSchema,
            limit: expressibleNumberSchema,
            cell_trigger: ts.lazy(() => expressibleRowTriggerSchema),
            group_trigger: ts.lazy(() => expressibleRowTriggerSchema),
            empty: ts.lazy(() => vizEmptySchema),
            legend: expressibleBooleanSchema,
          },
          { required: ['from', 'entity'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockWaffle = {
  '@block/waffle': BlockWaffleInput;
};

export const blockWaffleSchema = ts.exact<BlockWaffle>()(
  blocksDocument.def(
    'BlockWaffle',
    ts.robject({
      '@block/waffle': blockWaffleInputSchema,
    }),
  ),
);
