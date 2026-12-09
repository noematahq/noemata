import { ts } from '@noemata/tinyschema';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import { queryValueExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import {
  asExpressibleSchema,
  expressibleDataTableSchema,
  expressibleDomainSchema,
  expressibleQueryValueExpressionTextSchema,
  type Expressible,
  type ExpressibleDataTable,
  type ExpressibleDomain,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleRowTriggerSchema,
  type ExpressibleRowTrigger,
} from '@noemata/frames-schema/blocks/nodes/row_trigger.ts';
import type { TableRowHeight } from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import { tableRowHeightSchema } from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import {
  vizEmptySchema,
  type VizEmpty,
} from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import {
  blockDeferOnSchema,
  blockDeferSchema,
  type BlockDefer,
  type BlockDeferOn,
} from '@noemata/frames-schema/blocks/nodes/blocks/defer.ts';
import { rowsSchema, type Rows } from '../constants.ts';
import { asSchema, type As } from '../with_as.ts';
import { triggerableSchema } from '../../triggerable.ts';
import type { Triggerable } from '../../triggerable.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressionOperator } from '../../expressions/index.ts';
import { expressionOperatorSchema } from '../../expressions/index.ts';

/**
 * The named outputs `@block/timeline` can publish into its subtree via `as`.
 *
 * - `selected` — the clicked event, as a single-row `Table` (null until an
 *   event is clicked). The primary output, so a bare-string `as` binds this.
 */
const TIMELINE_OUTPUTS = ['selected'] as const;
export type TimelineOutput = (typeof TIMELINE_OUTPUTS)[number];

/** The output a bare-string `as` publishes — the clicked event. */
export const TIMELINE_PRIMARY_OUTPUT: TimelineOutput = 'selected';

/**
 * Timeline's defer alias to the shared block-level {@link BlockDefer} — same
 * shape as `@block/table`'s `defer`. The events render immediately; each
 * defer entry loads non-blockingly and left-joins onto the events when it
 * arrives. Tall's `append` block reads deferred columns off the joined row.
 */
type TimelineDefer = BlockDefer;

const timelineDeferSchema = blockDeferSchema;

/**
 * Cap the tall feed at N latest rows and hand the overflow to a `… N more`
 * link. The default cap is 8 rows. When `cap.click` is set, the link opens
 * that triggerable without an event row in scope. Otherwise the link expands
 * the rest of the feed in place.
 */
interface TimelineTallCapOverflow {
  cap: {
    rows?: number;
    /** Activator for the "… N more" link. */
    click?: Triggerable;
  };
}

const timelineTallCapOverflowSchema = ts.exact<TimelineTallCapOverflow>()(
  blocksDocument.def(
    'TimelineTallCapOverflow',
    ts.object(
      {
        cap: ts.object(
          {
            rows: ts.number({ minimum: 1 }),
            click: ts.lazy(() => triggerableSchema),
          },
          { required: [], additionalProperties: false },
        ),
      },
      { required: ['cap'], additionalProperties: false },
    ),
  ),
);

/**
 * Props both timeline variants share — the event source, the channel names,
 * defers, row trigger, empty, and outputs. Each variant then adds its
 * layout-specific props on top: rail adds none today; tall adds `append`,
 * `compact`, `row_height`, and `overflow`.
 */
export interface TimelineSharedProps extends VizProps {
  /** The events — e.g. detection records from the alerts/changes views. */
  from: ExpressibleDataTable;
  /** Column expression for the event's moment. Epoch ms or an ISO/date value. */
  x1: ExpressibleQueryValueExpressionText;
  /**
   * Column expression for the end of the event's window. Read only on rows
   * whose `window` reading is true; a null reading there is a window still in
   * progress, drawn to the domain edge.
   */
  x2?: ExpressibleQueryValueExpressionText;
  /**
   * Column expression that is true on rows drawn as a window from `x1` to
   * `x2` (e.g. an alert from fire to resolve), tinted in the event's severity.
   * Other rows are point events.
   */
  window?: ExpressibleQueryValueExpressionText;
  /** Column expression for the event's display label. */
  label: ExpressibleQueryValueExpressionText;
  /**
   * Column expression for the event's severity: `critical`, `warning`, `ok`,
   * `info`, or `neutral`. Any other reading (or an omitted channel) renders
   * `neutral` — map source vocabularies (e.g. alert levels) in the query.
   */
  severity?: ExpressibleQueryValueExpressionText;
  /** Column expression for caption detail (hover cards). */
  detail?: ExpressibleQueryValueExpressionText;
  /**
   * Column expression for the row's alert transition: `fired`, `escalated`,
   * `de-escalated`, `resolved`, or `retired`. A feed row carrying one shows
   * the transition as a badge before the label; an empty reading shows none.
   */
  transition?: ExpressibleQueryValueExpressionText;
  /** Column expressions for the change's before → after pair (hover card). */
  before?: ExpressibleQueryValueExpressionText;
  after?: ExpressibleQueryValueExpressionText;
  /**
   * Deferred column sets joined onto each event once they land. Each entry's
   * `from` is a Table-valued query loaded non-blockingly and left-joined by
   * its `on` keys — same contract as `@block/table`'s `defer`. Tall's
   * `append` block reads the joined columns off each row.
   */
  defer?: Record<string, TimelineDefer>;
  /**
   * What activating an event does: `click` opens a triggerable with the
   * event's row bound, `link` makes the event a real anchor resolved against
   * its row, and `peek` does both. Rail captions without a
   * `labels.trigger` open this trigger's `click`. See
   * {@link ExpressibleRowTrigger}.
   */
  event_trigger?: ExpressibleRowTrigger;
  /**
   * Publish named outputs into this block's subtree. See {@link As} and
   * {@link TIMELINE_OUTPUTS}; a bare string binds the clicked event.
   */
  as?: As<TimelineOutput>;
  /**
   * Authored empty state — a one-line reason (and optional CTA block) shown
   * when the source resolves to no events. See {@link VizEmpty}.
   */
  empty?: VizEmpty;
}

/** Shared open fragment for both timeline variants. */
const timelineSharedPropsSchema = blocksDocument.def(
  'TimelineSharedProps',
  ts.allOf([
    vizPropsSchema,
    ts.object(
      {
        from: expressibleDataTableSchema,
        x1: expressibleQueryValueExpressionTextSchema,
        x2: expressibleQueryValueExpressionTextSchema,
        window: expressibleQueryValueExpressionTextSchema,
        label: expressibleQueryValueExpressionTextSchema,
        severity: expressibleQueryValueExpressionTextSchema,
        detail: expressibleQueryValueExpressionTextSchema,
        transition: expressibleQueryValueExpressionTextSchema,
        before: expressibleQueryValueExpressionTextSchema,
        after: expressibleQueryValueExpressionTextSchema,
        defer: ts.object({}, { additionalProperties: timelineDeferSchema }),
        event_trigger: ts.lazy(() => expressibleRowTriggerSchema),
        as: asSchema(TIMELINE_OUTPUTS),
        empty: ts.lazy(() => vizEmptySchema),
      },
      { required: ['from', 'x1', 'label'], dependentRequired: { x2: ['window'] } },
    ),
  ]),
);

/**
 * The rows a rail label or chip covers: events whose `on` columns equal the
 * row's. A bare string matches the same-named column on both sides; a record
 * maps `{ <event column>: <row column> }`. Same shape as `defer.on`.
 */
type TimelineCoverOn = BlockDeferOn;

/**
 * Captions tiered above and below the rail. Each row of the labels table is
 * one caption, placed in table order: a label that fits no tier near its
 * moment drops, so the table's order is its placement priority.
 *
 * Without `pipeline` the labels table is the events table, and each label
 * covers its own event. With `pipeline`, the operators run over the events
 * table (a from-less `@expr/query` groups, sorts, or limits it), and each
 * label covers the events matching its `on` columns, narrowed to `[x1, x2]`
 * when both are set.
 */
interface TimelineRailLabels {
  /** Operators applied to the events table to produce the labels table. */
  pipeline?: ExpressionOperator[];
  /** Column holding the caption text. Rows with an empty caption are skipped. */
  text: QueryValueExpressionText;
  /** Column holding the label's moment. Omitted, the label sits at its earliest covered event. */
  x?: QueryValueExpressionText;
  /** Column holding the label's severity. Omitted, it reads the highest covered severity. */
  severity?: QueryValueExpressionText;
  /** Column holding how many events the label stands for; above 1 the caption reads `×N`. */
  count?: QueryValueExpressionText;
  /**
   * Column holding the side of the rail the label is placed on: `above` or
   * `below`. Any other reading, or an omitted channel, lets the label take
   * either side.
   */
  side?: QueryValueExpressionText;
  /** Key columns linking a pipelined label to the events it covers. Omitted, every event matches. */
  on?: TimelineCoverOn;
  /** Columns bounding the covered events' moments, inclusive. */
  x1?: QueryValueExpressionText;
  x2?: QueryValueExpressionText;
  /**
   * What activating a caption does, resolved against the caption's label row.
   * Replaces the block's `event_trigger` for captions. See
   * {@link ExpressibleRowTrigger}.
   */
  trigger?: ExpressibleRowTrigger;
}

const timelineRailLabelsSchema = ts.exact<TimelineRailLabels>()(
  blocksDocument.def(
    'TimelineRailLabels',
    ts.object(
      {
        pipeline: ts.array(
          ts.lazy(() => expressionOperatorSchema),
          { minItems: 1 },
        ),
        text: queryValueExpressionTextSchema,
        x: queryValueExpressionTextSchema,
        severity: queryValueExpressionTextSchema,
        count: queryValueExpressionTextSchema,
        side: queryValueExpressionTextSchema,
        on: blockDeferOnSchema,
        x1: queryValueExpressionTextSchema,
        x2: queryValueExpressionTextSchema,
        trigger: ts.lazy(() => expressibleRowTriggerSchema),
      },
      { required: ['text'], additionalProperties: false },
    ),
  ),
);

/**
 * A strip of chips above the rail, one per row of the chips table. The
 * `pipeline` runs over the events table (typically a from-less `@expr/query`
 * grouping by rule, workflow, or frame). Clicking a chip hides the events it
 * covers, and the labels whose covered events are all hidden, on this rail.
 */
interface TimelineRailChips {
  /** Operators applied to the events table to produce the chips table. */
  pipeline: ExpressionOperator[];
  /** Column holding the chip text. */
  label: QueryValueExpressionText;
  /** Column holding the chip's event count. */
  count?: QueryValueExpressionText;
  /** Column holding the chip's severity. Omitted, it reads the highest covered severity. */
  severity?: QueryValueExpressionText;
  /** Key columns linking a chip to the events it covers. Defaults to the `label` column name. */
  on?: TimelineCoverOn;
}

const timelineRailChipsSchema = ts.exact<TimelineRailChips>()(
  blocksDocument.def(
    'TimelineRailChips',
    ts.object(
      {
        pipeline: ts.array(
          ts.lazy(() => expressionOperatorSchema),
          { minItems: 1 },
        ),
        label: queryValueExpressionTextSchema,
        count: queryValueExpressionTextSchema,
        severity: queryValueExpressionTextSchema,
        on: blockDeferOnSchema,
      },
      { required: ['pipeline', 'label'], additionalProperties: false },
    ),
  ),
);

/**
 * Options for the rail's `fy` rows. The field names and meanings follow
 * `@block/plot`'s `scales.fy`.
 */
interface TimelineRailFacetOptions {
  /**
   * The rows and their order. A row listed here renders when it has no
   * events, and events whose `fy` reading is not listed are omitted. Omitted,
   * the rows are the distinct `fy` readings, sorted.
   */
  domain?: ExpressibleDomain;
  /** `false` hides the row titles. */
  axis?: boolean;
  /** Height of each row, such as `'20r'`. Omitted, the rows divide the block's height. */
  row_height?: Rows;
}

const timelineRailFacetOptionsSchema = ts.exact<TimelineRailFacetOptions>()(
  blocksDocument.def(
    'TimelineRailFacetOptions',
    ts.object(
      {
        domain: expressibleDomainSchema,
        axis: ts.boolean(),
        row_height: rowsSchema,
      },
      { required: [], additionalProperties: false },
    ),
  ),
);

/** Scale options of the rail. See {@link TimelineRailFacetOptions}. */
interface TimelineRailScales {
  fy?: TimelineRailFacetOptions;
}

const timelineRailScalesSchema = ts.exact<TimelineRailScales>()(
  blocksDocument.def(
    'TimelineRailScales',
    ts.object(
      { fy: timelineRailFacetOptionsSchema },
      { required: [], additionalProperties: false },
    ),
  ),
);

/**
 * The rail variant — a wide axis-aligned strip: markers on the time axis,
 * `labels` tiered above and below, and `chips` above the strip. `fy` splits
 * the strip into rows over one time axis.
 */
export interface BlockTimelineRailProps extends TimelineSharedProps {
  /**
   * Column expression naming the row an event is drawn in. Each distinct
   * reading is one line of markers, titled with the reading. `labels` are
   * computed for each row from that row's events.
   */
  fy?: ExpressibleQueryValueExpressionText;
  /** Options for the `fy` rows. Requires `fy`. */
  scales?: TimelineRailScales;
  /** Captions around the rail. See {@link TimelineRailLabels}. */
  labels?: TimelineRailLabels;
  /** Toggle chips above the rail. See {@link TimelineRailChips}. */
  chips?: TimelineRailChips;
}

const blockTimelineRailPropsSchema = ts.exact<BlockTimelineRailProps>()(
  blocksDocument.def(
    'BlockTimelineRailProps',
    ts.allOf(
      [
        timelineSharedPropsSchema,
        ts.object(
          {
            fy: expressibleQueryValueExpressionTextSchema,
            scales: timelineRailScalesSchema,
            labels: timelineRailLabelsSchema,
            chips: timelineRailChipsSchema,
          },
          {
            dependentRequired: { scales: ['fy'] },
          },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/**
 * The tall variant — a latest-first feed of one row per event, alongside a
 * center rail that carries the enclosing window's severity between rows.
 * Adds `append`, `compact`, `row_height`, and `overflow` on top of the
 * shared props.
 */
export interface BlockTimelineTallProps extends TimelineSharedProps {
  /**
   * A block rendered right-aligned on every row, reduced in a per-row scope
   * where the event's fields (and any `defer`-joined columns) are bound as
   * context values. Common shapes: a `@block/plot` reading a nested spark
   * column, a `@block/kv` reading value fields, a `@block/stat`.
   */
  append?: Block;
  /**
   * Compact rows: one-line, no caption, smaller marker. Bindable so a
   * density toggle can flip it. Defaults to `false`.
   */
  compact?: Expressible<boolean>;
  /**
   * Row height in text-line multiples: `'auto'` picks `'1.5'` when the row
   * has a caption, `'1'` otherwise. `'1'` / `'1.5'` pin it. Same scale as
   * `@block/table.row_height`.
   */
  row_height?: TableRowHeight;
  /**
   * How to bound the feed's height. Currently only `cap`: show up to
   * `overflow.cap.rows` (default 8) latest-first, and a `… N more` link
   * activates `cap.click` (a drawer, typically) or expands in place.
   */
  overflow?: TimelineTallCapOverflow;
}

const blockTimelineTallPropsSchema = ts.exact<BlockTimelineTallProps>()(
  blocksDocument.def(
    'BlockTimelineTallProps',
    ts.allOf(
      [
        timelineSharedPropsSchema,
        ts.object({
          append: ts.lazy(() => blockSchema),
          compact: asExpressibleSchema('TimelineTallCompact', ts.boolean()),
          row_height: ts.lazy(() => tableRowHeightSchema),
          overflow: timelineTallCapOverflowSchema,
        }),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

/**
 * The `@block/timeline` input — a tagged union whose discriminator is the
 * layout name. Authors write `{ rail: {…} }` or `{ tall: {…} }` at the
 * block's root; there is no other prop at that level. Both variants share
 * the event source and channel props (see {@link TimelineSharedProps}).
 */
export type BlockTimelineInput =
  { rail: BlockTimelineRailProps } | { tall: BlockTimelineTallProps };

const blockTimelineRailWrapperSchema = ts.exact<{ rail: BlockTimelineRailProps }>()(
  blocksDocument.def(
    'BlockTimelineRail',
    ts.object(
      { rail: blockTimelineRailPropsSchema },
      { required: ['rail'], additionalProperties: false },
    ),
  ),
);

const blockTimelineTallWrapperSchema = ts.exact<{ tall: BlockTimelineTallProps }>()(
  blocksDocument.def(
    'BlockTimelineTall',
    ts.object(
      { tall: blockTimelineTallPropsSchema },
      { required: ['tall'], additionalProperties: false },
    ),
  ),
);

const blockTimelineInputSchema = ts.exact<BlockTimelineInput>()(
  blocksDocument.def(
    'BlockTimelineInput',
    ts.taggedUnion([blockTimelineRailWrapperSchema, blockTimelineTallWrapperSchema]),
  ),
);

export type BlockTimeline = {
  '@block/timeline': BlockTimelineInput;
};

export const blockTimelineSchema = ts.exact<BlockTimeline>()(
  blocksDocument.def(
    'BlockTimeline',
    ts.robject({
      '@block/timeline': blockTimelineInputSchema,
    }),
  ),
);
