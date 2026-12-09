import intersection from 'lodash-es/intersection.js';
import type { Observable } from 'rxjs';
import { combineLatest, map, of } from 'rxjs';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import type { Table } from '@noemata/table/table.ts';
import { Column } from '@noemata/table/column.ts';
import {
  isPairType,
  PAIR_BACKGROUND,
  PAIR_FOREGROUND,
  unpackGrain,
  unpackPair,
} from '@noemata/table/pair.ts';
import type { Format } from '@noemata/format/format.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type { ScalarValue } from '@noemata/table/scalar.ts';
import { withConstantColumn } from '@noemata/table/with_constant_column.ts';
import { element, type Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { ElementStack } from '@noemata/frames/shared/blocks/nodes/blocks/stack/stack_element.ts';
import type {
  PlotMarkData,
  PlotScalelessMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import type { PlotScales } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { BlockPlot } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_schema.ts';
import type { Rows } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementStat } from '@noemata/frames/shared/blocks/nodes/blocks/stat/stat_element.ts';
import type {
  BlockStatInput,
  BlockStatMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/stat/stat_schema.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprRaw } from '@noemata/frames-schema/blocks/nodes/expressions/raw/raw_schema.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { coerceScalar, expectTable } from '../../../../values/lift.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { createVizPanelReducer, type PanelDefaults } from '../panel/build_panel.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { ValueBinding } from '../../../runtime/context/value_binding.ts';
import { useExpression$ } from '../../../runtime/hooks/use_expression.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { scaffoldColumns, timeAxisColumnOf, timeContextOf } from '../../../../time/time_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { StatColumnMissingError } from './stat_errors.ts';

/** Fixed height of a compact stat's sparkline strip. */
const COMPACT_SPARKLINE_HEIGHT: Rows = '8r';

/** The sparkline source of a stat whose series is suppressed. */
const NO_SERIES_SOURCE$ = of(undefined);

/** Denser than a generic card so label, reading, and delta fit one grid row. */
const STAT_DEFAULTS: PanelDefaults = { padding: 'md', gap: 'xs' };

/**
 * A compact stat's title is a small muted label close above the value. On an
 * elevated surface (inside a card) the stat sits flush with the card's content.
 */
const COMPACT_DEFAULTS: PanelDefaults = {
  elevatedPadding: 'none',
  gap: 'xs',
  title: { size: 'xs', color: 'muted', white_space: 'nowrap' },
};

/**
 * What the stat renders: its foreground reading, plus the background it is
 * read against when the source column carried one.
 */
interface StatReading {
  value: ScalarValue;
  background: ScalarValue | undefined;
}

/** Convert a read cell to the primitive the element renders; anything else is empty. */
function cellValue(value: unknown): ScalarValue {
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  return null;
}

/**
 * Row 0 of a value column, split into foreground and background when the cell
 * is a pair. A whole-window reading is a single row; a table whose value
 * columns are constant across rows repeats it, so the first row is the answer
 * either way. No rows at all reads as empty.
 *
 * Reads the one cell rather than unpacking the column — the column may be a
 * bucketed series, and only its first row is wanted.
 */
function firstReading(column: Column): StatReading {
  if (column.length === 0) {
    return { value: null, background: undefined };
  }
  const cell = column.raw(0);
  if (!isPairType(column.type) || cell === null || typeof cell !== 'object') {
    return { value: cellValue(cell), background: undefined };
  }
  const pair = cell as Record<string, unknown>;
  return {
    value: cellValue(pair[PAIR_FOREGROUND] ?? null),
    background: cellValue(pair[PAIR_BACKGROUND] ?? null),
  };
}

/**
 * Resolve the stat's reading. With `from` set, `value` names a column in it —
 * and a **pair** cell (`@expr/paired_query` with a background) splits into the
 * foreground and the background in one read. Without `from`, `value` is the
 * reading itself, resolved as an expression.
 *
 * When the column is a **grain struct** — `@expr/paired_query` with a
 * `resolution` — its `window` field is the honest headline: the whole-window
 * reading, its own unbucketed query, where row 0 of the `series` field would be
 * the first bucket.
 */
function readStat(
  table: Table | undefined,
  column: string | undefined,
  resolved: unknown,
): StatReading {
  if (column === undefined) {
    return { value: cellValue(coerceScalar(resolved).value), background: undefined };
  }
  if (table === undefined) {
    return { value: null, background: undefined };
  }
  const source = table.tryGetChild(column);
  if (!source) {
    throw new StatColumnMissingError('value', column, table.names);
  }
  return firstReading(unpackGrain(source)?.window ?? source);
}

/** A resolved sparkline: the foreground table, its background twin, and the channels. */
interface StatSeries {
  foreground: Table;
  background: Table | undefined;
  x: string;
  y: string;
  /** Column that groups series values. */
  color: string | undefined;
}

/**
 * The y column when the author named none: the sole data column (the
 * unambiguous case). No data column, or more than one, yields `undefined`
 * so the caller skips the sparkline rather than guessing.
 */
function soleDataColumn(table: Table, except: string | undefined): string | undefined {
  const scaffold = scaffoldColumns(table);
  const dataColumns = table.names.filter((name) => !scaffold.has(name) && name !== except);
  return dataColumns.length === 1 ? dataColumns[0] : undefined;
}

/**
 * Synthetic axis column holding the window's start on every row. It exists for
 * one shape: a whole-window paired reading drawn as bars, where the two halves
 * need a band to sit side by side in and the source has no bucket to supply
 * one. Nothing else draws against a constant axis — a line through a single
 * point shows nothing, and mounting a plot beside the reading to draw it would
 * halve the tile for no gain.
 */
const WINDOW_AXIS_COLUMN = '__window';

/**
 * The table's own time axis, or — when `constant` is allowed and the reading
 * covers a whole window rather than a grid of buckets — a synthetic one at the
 * window's start. `undefined` when there is nothing to draw against.
 */
function timeAxis(
  table: Table,
  { constant }: { constant: boolean },
): { table: Table; column: string } | undefined {
  const column = timeAxisColumnOf(table);
  if (column !== undefined) {
    return { table, column };
  }
  const time = timeContextOf(table);
  if (!constant || time === undefined) {
    return undefined;
  }
  const values = new Array<number>(table.numRows).fill(time.window.start);
  const axis = Column.fromArray(values, timestamp(TimeUnit.MILLISECOND));
  return { table: table.append([WINDOW_AXIS_COLUMN, axis]), column: WINDOW_AXIS_COLUMN };
}

/**
 * Build the sparkline table(s) from a series source, or `undefined` when there
 * is nothing to draw.
 *
 * The per-bucket reading is the `y` column itself, or — when `y` is a **grain
 * struct** (a paired query's metric) — its `series` field, so the headline and
 * the sparkline come from one column. A pair reading is unpacked into two
 * tables drawing the same shape, because plot resolves a materialized table's
 * channels as literal column names; `y` keeps its authored name in both.
 */
function buildStatSeries(
  table: Table,
  namedX: string | undefined,
  namedY: string | undefined,
  shape: BlockStatMark,
  color: string | undefined,
): StatSeries | undefined {
  const y = namedY ?? soleDataColumn(table, color);
  if (y === undefined) {
    return undefined;
  }
  if (color !== undefined && !table.hasColumn(color)) {
    throw new StatColumnMissingError('series.color', color, table.names);
  }
  const source = table.tryGetChild(y);
  if (!source) {
    // Only reachable for a named `y`; an inferred one came from `table.names`.
    throw new StatColumnMissingError('series.value', y, table.names);
  }
  const series = unpackGrain(source)?.series ?? source;
  const pair = unpackPair(series);
  // An unnamed x follows the source's own time context, which also carries the
  // bucket width the over-time retag reads and the window the axis is drawn on.
  // A source with no time axis has no line to draw — skip it rather than
  // failing the whole stat.
  const axis =
    namedX === undefined
      ? timeAxis(table, { constant: shape === 'bar' && pair !== undefined })
      : { table, column: namedX };
  if (axis === undefined) {
    return undefined;
  }
  const { table: axisTable, column: x } = axis;
  if (!axisTable.hasColumn(x)) {
    throw new StatColumnMissingError('series.x', x, axisTable.names);
  }
  // Keep the x axis and the query scaffold — the bucket the context points at,
  // which the over-time retag and the gap-fill grid both read — then add the
  // per-bucket reading back under `y` (the source column may be a struct we've
  // unpacked, so it's added, not selected).
  const kept = [...scaffoldColumns(axisTable), x, ...(color !== undefined ? [color] : [])];
  const base = axisTable.select(intersection(kept, axisTable.names));
  if (!pair) {
    return { foreground: base.append([y, series]), background: undefined, x, y, color };
  }
  return {
    foreground: base.append([y, pair.foreground]),
    background: base.append([y, pair.background]),
    x,
    y,
    color,
  };
}

/**
 * Opacity of the background series, muting it against the solid foreground so
 * the two read as "now vs. then". Applies to whichever shape `series.mark`
 * picked — a line's stroke, an area's fill, a bar's rect.
 */
const BACKGROUND_OPACITY = 0.4;

/**
 * Synthetic column naming which half of a pair a row belongs to. It is the
 * grouped bar's *inner* axis, so each bucket shows its background bar beside
 * its foreground one. Same convention as the plot reducer's `__series` /
 * `__value`.
 */
const PAIR_FACET_COLUMN = '__pair';

/**
 * Order within a bucket's group: the background (the earlier window) sits left
 * of the foreground, so each pair reads as "then, now". Plot would otherwise
 * derive the band domain from the data and order the halves however the values
 * sort. The bucket axis itself needs no domain — time sorts naturally.
 */
const PAIR_GROUP_SCALES: PlotScales = {
  x: { domain: [PAIR_BACKGROUND, PAIR_FOREGROUND] },
};

/** The plot mark each authored series shape draws as. */
function statMark(
  mark: BlockStatMark,
  channels: {
    from: PlotMarkData['from'];
    x: string;
    y: string;
    color?: string;
    opacity?: number;
    fill?: PlotMarkData['fill'];
  },
): PlotScalelessMark {
  switch (mark) {
    case 'area':
      return { area_y: channels };
    case 'bar':
      return { bar_y: channels };
    case 'line':
      return { line_y: channels };
  }
}

/**
 * One half of a pair as a bar mark inside each bucket's group. Two bar series
 * at the same x occlude each other, so the pair is grouped rather than
 * overlaid: `fx` holds the bucket (`bucket` is the time axis both halves share,
 * the background having been re-based onto it) and `x` holds which half, so the
 * two bars abut within a bucket and the bands space the buckets apart. That is
 * `@block/plot`'s standard grouped-bar shape — group on `fx`, series on `x`.
 *
 * `from` reads the half's table with its {@link PAIR_FACET_COLUMN} added.
 */
function pairGroupedBar(
  from: ExprRaw,
  bucket: string,
  y: string,
  color: string | undefined,
  fill: PlotMarkData['fill'],
  opacity?: number,
): PlotScalelessMark {
  return {
    bar_y: {
      from,
      x: PAIR_FACET_COLUMN,
      fx: bucket,
      y,
      ...(color !== undefined && { color }),
      ...(fill !== undefined && { fill }),
      ...(opacity !== undefined && { opacity }),
    },
  };
}

/**
 * An `@expr/raw` over a binding that holds `table`, or `undefined` while
 * `table` is. The expression keeps its identity for the hook's lifetime, so a
 * sparkline mark that reads it receives a refreshed table as a new value of
 * the binding instead of a new mark.
 */
function useTableFrom(table: Table | undefined): ExprRaw | undefined {
  const ref = useRef<{ binding: ValueBinding<Table>; from: ExprRaw } | null>(null);
  if (table === undefined) {
    return undefined;
  }
  if (ref.current === null) {
    const binding = new ValueBinding(table);
    ref.current = { binding, from: expr('@expr/raw', binding) };
  } else {
    ref.current.binding.set(table);
  }
  return ref.current.from;
}

/** The sparkline's marks plus any shared scales they need. */
interface StatSparkline {
  marks: PlotScalelessMark[];
  scales?: PlotScales;
}

const createStatReducer = createVizPanelReducer<BlockStatInput, ElementStack>(
  (props) => {
    const color$ = useExpression$(props.color);
    const delta$ = useExpression$(props.delta);
    const label$ = useExpression$(props.label);

    const compact$ = useExpression$<boolean>(props.compact);

    const valueColumn =
      props.from !== undefined && typeof props.value === 'string' ? props.value : undefined;

    const fromExpr = useMemo(
      () => (props.from !== undefined ? toDataTableExpression(props.from) : undefined),
      [props.from],
    );
    const from$ = useExpression$(fromExpr);
    const valueExpr$ = useExpression$(valueColumn === undefined ? props.value : undefined);

    const reading$ = useMemo(
      (): Observable<StatReading> =>
        combineLatest([from$, valueExpr$]).pipe(
          map(([table, resolved]) =>
            readStat(table === undefined ? undefined : expectTable(table), valueColumn, resolved),
          ),
          abortableShareReplay(),
        ),
      [from$, valueExpr$, valueColumn],
    );

    // The series draws from its own `from` when the author gave one (a second
    // table), otherwise from the block's `from` — where a bucketed paired query
    // already carries the per-bucket reading, so `from` + `value` alone draws a
    // sparkline. `series: false` suppresses it — for a metric whose column has a
    // series but which should read as a bare number. The default source reuses
    // `from$`: each `useExpression$` call compiles its own query, so compiling
    // `fromExpr` again would run the query twice. `buildStatSeries` also returns
    // nothing when the source names no time axis, so a scalar `from` yields no
    // sparkline unless it is a paired reading drawn as bars, which groups its
    // two halves in one band.
    const suppressed = props.series === false;
    const seriesConfig = props.series === false ? undefined : props.series;
    // Keyed on the `from` value, not the `series` object identity: a parent that
    // rebuilds props (a `@block/foreach` body) would otherwise re-lift the same
    // source and re-run the query every cycle.
    const authoredSeriesFromExpr = useMemo(
      () =>
        seriesConfig?.from !== undefined ? toDataTableExpression(seriesConfig.from) : undefined,
      [seriesConfig?.from],
    );
    const authoredSeriesFrom$ = useExpression$(authoredSeriesFromExpr);
    const seriesFrom$ = suppressed
      ? NO_SERIES_SOURCE$
      : authoredSeriesFromExpr !== undefined
        ? authoredSeriesFrom$
        : from$;

    const seriesX = seriesConfig?.x;
    const seriesY = seriesConfig?.value ?? valueColumn;

    const seriesShape = seriesConfig?.mark ?? 'line';
    const seriesColor = seriesConfig?.color;
    const seriesFill = seriesConfig?.fill;

    const series$ = useMemo(
      (): Observable<StatSeries | undefined> =>
        seriesFrom$.pipe(
          map((value) =>
            value === undefined
              ? undefined
              : buildStatSeries(expectTable(value), seriesX, seriesY, seriesShape, seriesColor),
          ),
          abortableShareReplay(),
        ),
      [seriesFrom$, seriesX, seriesY, seriesShape, seriesColor],
    );

    const empty$ = useVizEmptyMessage$(props.empty);
    const format$ = useExpression$<Format>(props.format);

    const combined$ = useMemo(
      () =>
        combineLatest([reading$, color$, delta$, label$, series$, empty$, format$, compact$]).pipe(
          abortableShareReplay(),
        ),
      [reading$, color$, delta$, label$, series$, empty$, format$, compact$],
    );

    const [reading, color, delta, label, series, emptyMessage, format, resolvedCompact] =
      useAsyncValue(useObservable(combined$));
    const compact = resolvedCompact === true;

    // Authored empty state — the same "nothing to show" signal the component
    // detects (a null or non-finite value renders the "—" placeholder),
    // computed here so the CTA block only mounts when it will actually show.
    const statValue = reading.value;
    const isEmptyValue =
      statValue === null || (typeof statValue === 'number' && !Number.isFinite(statValue));
    const emptyElement = vizEmptyElement(props.empty, emptyMessage, 'No data', isEmptyValue);

    // A pair of bars groups per bucket (see `pairGroupedBar`), so each half's
    // table carries the half it belongs to.
    const sparklineTables = useMemo(() => {
      if (!series) {
        return { foreground: undefined, background: undefined };
      }
      if (seriesShape === 'bar' && series.background) {
        return {
          foreground: withConstantColumn(series.foreground, PAIR_FACET_COLUMN, PAIR_FOREGROUND),
          background: withConstantColumn(series.background, PAIR_FACET_COLUMN, PAIR_BACKGROUND),
        };
      }
      return { foreground: series.foreground, background: series.background };
    }, [series, seriesShape]);
    // The marks read the tables through bindings, so a refreshed series keeps
    // the plot's marks and their compiled sources; only a change of the
    // series' columns or of the pair builds new marks.
    const foregroundFrom = useTableFrom(sparklineTables.foreground);
    const backgroundFrom = useTableFrom(sparklineTables.background);
    const markX = series?.x;
    const markY = series?.y;
    const markColor = series?.color;

    const sparkline = useMemo((): StatSparkline => {
      if (foregroundFrom === undefined || markX === undefined || markY === undefined) {
        return { marks: [] };
      }
      const shape = seriesShape;

      // Bars can't overlay — the foreground would hide the background at every
      // shared x — so a pair of bars groups per bucket instead, interleaving the
      // two windows (then, now, then, now) rather than running one after the other.
      if (shape === 'bar' && backgroundFrom !== undefined) {
        return {
          marks: [
            pairGroupedBar(backgroundFrom, markX, markY, markColor, seriesFill, BACKGROUND_OPACITY),
            pairGroupedBar(foregroundFrom, markX, markY, markColor, seriesFill),
          ],
          scales: PAIR_GROUP_SCALES,
        };
      }

      const marks: PlotScalelessMark[] = [];

      // Background first, so the foreground draws on top. Both draw against the
      // foreground's own time axis — a shifted background's values were zipped
      // onto it row by row — so the two overlay without a join.
      if (backgroundFrom !== undefined) {
        marks.push(
          statMark(shape, {
            from: backgroundFrom,
            x: markX,
            y: markY,
            ...(markColor !== undefined && { color: markColor }),
            opacity: BACKGROUND_OPACITY,
            ...(seriesFill !== undefined && { fill: seriesFill }),
          }),
        );
      }
      marks.push(
        statMark(shape, {
          from: foregroundFrom,
          x: markX,
          y: markY,
          ...(markColor !== undefined && { color: markColor }),
          ...(seriesFill !== undefined && { fill: seriesFill }),
        }),
      );
      return { marks };
    }, [foregroundFrom, backgroundFrom, markX, markY, markColor, seriesShape, seriesFill]);

    // Memoized apart from the reading, so a refreshed reading keeps the plot's
    // props and the plot keeps its compiled marks.
    const plotBox = useMemo((): Node | null => {
      if (sparkline.marks.length === 0) {
        return null;
      }
      // `multi` even for a lone mark: it is where the whole-plot flags and the
      // shared scales live, so one shape covers a bare sparkline, an overlaid
      // pair, and a faceted one. `chrome: false` — embedded, not a standalone card.
      const plotBlock: BlockPlot = {
        '@block/plot': {
          multi: {
            compact: true,
            marks: sparkline.marks,
            chrome: false,
            ...(sparkline.scales !== undefined && { scales: sparkline.scales }),
          },
        },
      };
      // A compact stat caps the plot at a fixed-height strip.
      return {
        '@block/box': {
          width: 'fill',
          ...(compact && { height: COMPACT_SPARKLINE_HEIGHT }),
          block: plotBlock,
        },
      };
    }, [sparkline, compact]);

    const children = useMemo(() => {
      const statElement: ElementStat = element({
        '@element/stat': {
          ...(emptyElement !== null && { children: { empty: emptyElement } }),
          value: statValue,
          ...(compact && { compact }),
          format: 'number',
          ...(format !== undefined && { format }),
          ...(color !== undefined && { color }),
          ...(label !== undefined && { label }),
          ...(reading.background !== undefined && {
            background: {
              value: reading.background,
              delta: delta ?? 'relative',
              ...(props.polarity !== undefined && { polarity: props.polarity }),
            },
          }),
        },
      });

      if (plotBox === null) {
        return [statElement];
      }

      // With a plot present, split the row evenly: the stat text and the
      // plot each take 50% (`fill` → `flex: 1`). The stat is already a
      // reduced element, so it rides inside a `fill` stack (which accepts
      // any `Node`) rather than a `@block/box` (which only wraps a `Block`).
      const children: Node[] = [
        {
          '@element/stack': {
            direction: 'column',
            width: 'fill',
            children: [statElement],
          },
        },
        plotBox,
      ];

      return children;
    }, [
      statValue,
      reading.background,
      color,
      format,
      props.polarity,
      emptyMessage,
      emptyElement,
      delta,
      label,
      plotBox,
      compact,
    ]);

    // A compact stat's sparkline strip is centred vertically against the stat's text.
    return {
      element: {
        '@element/stack': {
          direction: 'row',
          gap: 'sm',
          ...(compact && { alignItems: 'center' as const }),
          children,
        },
      },
      ...(compact && { defaults: COMPACT_DEFAULTS }),
    };
  },
  { defaults: STAT_DEFAULTS },
);

export default createStatReducer;
