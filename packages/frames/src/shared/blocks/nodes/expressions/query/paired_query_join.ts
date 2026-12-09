import type { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { grainColumn, pairColumn } from '@noemata/table/pair.ts';
import { densify } from '../densify/densify.ts';
import { backgroundAlias, type PairedQueryStep } from './paired_query_plan.ts';

/** A planned step paired with the table it produced. */
export interface PairedQueryResult {
  step: PairedQueryStep;
  table: Table;
}

/**
 * Assemble a paired query's steps into one table.
 *
 * Each metric keeps its **authored name**. With a background declared, that
 * column becomes a `foreground` / `background` struct — which is itself the
 * signal, via `isPairType`; without one it stays the plain column an ordinary
 * query would have produced, so a paired query with no background is
 * indistinguishable from `@expr/query`. Nothing is renamed and no suffix is
 * emitted.
 *
 * A bucketed metric also folds its **whole-window** reading into the same
 * column, so the struct becomes `{ window, series }` (each of those a pair when
 * a background is declared) and one expression answers for both grains without
 * either being a rollup of the other.
 *
 * The pair is assembled client-side rather than asked of the database: a
 * same-window pair *could* come back as a ClickHouse named tuple, but a shifted
 * pair is two queries and has to be zipped here anyway, and building both the
 * same way keeps one code path and no dialect-specific tuple syntax to port to
 * DuckDB.
 */
export function joinPairedQuery(results: readonly PairedQueryResult[], aliases: string[]): Table {
  const rowsGrain = pairGrain(
    results.filter((result) => result.step.grain === 'rows'),
    aliases,
  );
  if (rowsGrain === undefined) {
    throw new Error('joinPairedQuery: a paired query always runs its foreground step');
  }

  const windowGrain = pairGrain(
    results.filter((result) => result.step.grain === 'window'),
    aliases,
  );

  const { base, metric, internal } = rowsGrain;
  const rows = base.numRows;

  // A metric's per-bucket reading is `rowsGrain`; when there is also a window
  // grain, fold its whole-window reading into the same column so the metric is
  // one self-describing struct. No window grain ⇒ scalar-only, and the reading
  // stays the plain (or paired) column an ordinary query would have produced.
  const column = (alias: string): Column | undefined => {
    const series = metric(alias);
    if (series === undefined) {
      return undefined;
    }
    const window = windowGrain?.metric(alias);
    return window !== undefined ? grainColumn(window, series, rows) : series;
  };

  const folded = new Map<string, Column>();
  for (const alias of aliases) {
    const built = column(alias);
    if (built !== undefined) {
      folded.set(alias, built);
    }
  }
  if (folded.size === 0) {
    return base;
  }

  // Rebuild in the base's own column order so the internal aliases drop out
  // without reordering anything a consumer might display.
  const entries = base.names
    .filter((name) => !internal.has(name))
    .map((name): readonly [string, Column] => [name, folded.get(name) ?? base.getChild(name)]);

  return Table.fromColumns(entries, base.meta);
}

/**
 * One grain's steps, resolved to a lookup from metric name to its reading —
 * the plain column an ordinary query produced, or a `foreground`/`background`
 * pair when a background was declared.
 */
interface PairedGrain {
  base: Table;
  /** The metric's reading (pair or plain), or `undefined` if the grain doesn't carry it. */
  metric: (alias: string) => Column | undefined;
  /** Internal `<alias>__background` columns that rode inline in the SELECT. */
  internal: Set<string>;
}

function pairGrain(
  results: readonly PairedQueryResult[],
  aliases: readonly string[],
): PairedGrain | undefined {
  const foregroundTable = results.find((result) => !result.step.shifted)?.table;
  if (foregroundTable === undefined) {
    return undefined;
  }
  const shiftedTable = results.find((result) => result.step.shifted)?.table;
  const [base, shifted] = congruentGrids(foregroundTable, shiftedTable);
  const rows = base.numRows;

  const paired = new Map<string, Column>();
  const internal = new Set<string>();

  for (const alias of aliases) {
    const foreground = base.tryGetChild(alias);
    if (!foreground) {
      continue;
    }

    // A same-window background rode along in the SELECT under an internal
    // alias; a shifted one is the twin table's same-named column.
    const inline = base.tryGetChild(backgroundAlias(alias));
    const background = inline ?? shifted?.tryGetChild(alias);
    if (background !== undefined) {
      if (inline) {
        internal.add(backgroundAlias(alias));
      }
      paired.set(alias, pairColumn(foreground, background, rows));
    }
  }

  return { base, metric: (alias) => paired.get(alias) ?? base.tryGetChild(alias), internal };
}

/**
 * The two windows of a bucketed pair, each completed to its own bucket grid.
 *
 * {@link pairColumn} zips the two by position, so the i-th foreground row has to
 * be the same bucket of its window as the i-th background row is of the earlier
 * one. A query returns only the buckets it found data in, and the two windows
 * rarely have data in the same ones — so each side is gap-filled here, over its
 * own effective window. The windows share a duration and a resolution, so their
 * grids have the same length and the pairing lines up by construction.
 *
 * The fill is `null` in every column: a bucket neither window measured has no
 * reading, and a `0` would read as one. Both sides pass through unchanged when
 * the pair is not bucketed (a scalar window grain) or has no background.
 */
function congruentGrids(base: Table, shifted: Table | undefined): [Table, Table | undefined] {
  if (shifted === undefined) {
    return [base, undefined];
  }
  return [completeGrid(base), completeGrid(shifted)];
}

/** One side of a pair with every bucket of its own grid present. */
function completeGrid(table: Table): Table {
  const buckets = table.meta.time?.buckets;
  if (buckets === undefined) {
    return table;
  }
  return densify(table, { along: buckets.column, by: [], fill: null });
}
