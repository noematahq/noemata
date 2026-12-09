import uniq from 'lodash-es/uniq.js';
import {
  IN_MEMORY_CHANGES_ANNOTATIONS,
  type InMemoryChanges,
} from '@noemata/sql/plan/query_plan.ts';
import {
  publishBoundInMemoryPlan,
  type SharedInMemoryPlan,
} from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import type {
  ChangesAnnotationName,
  ChangesSeasonality,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import { type ChangeKind } from '@noemata/frames-schema/blocks/nodes/expressions/changes/change_kind.ts';
import { timeAxisColumnOf } from '../../../../time/time_context.ts';
import { requireSeriesColumns, resolveAppendedNames, resolveSeriesAxis } from '../series_input.ts';

const EXPRESSION = '@expr/changes';

/** The name the series table has in a changes plan. */
const SERIES_TABLE = 'series';

export interface ChangesOptions {
  value: string;
  along?: string;
  by?: readonly string[];
  as?: Readonly<Partial<Record<ChangesAnnotationName, string>>>;
  kinds?: readonly ChangeKind[];
  minMagnitude?: number;
  maxChanges?: number;
  minSegmentSize?: number;
  seasonality?: ChangesSeasonality;
  /**
   * The instant `provisional` is judged against, as epoch milliseconds:
   * a change whose trailing evidence lies entirely before it is settled.
   * Defaults to the wall clock. A caller replaying a past window (a
   * scheduled occurrence evaluated late) passes that window's end, so the
   * flags do not depend on when the call runs.
   */
  now?: number;
}

/** An in-memory plan for detecting changes in a series table. */
export interface PlannedChanges {
  /** Runs the `changes` operation and keeps only the annotation columns. */
  plan: SharedInMemoryPlan;
  /** The settling instant, read once during planning and supplied at execution. */
  parameters: readonly [number];
  /** The source value, axis, and `by` columns under the planned table name. */
  tables: ReadonlyMap<string, Table>;
  /** The source table with the annotation columns of a plan result appended. */
  annotate(result: Table): Table;
}

/**
 * Plans change detection and keeps the plan of the latest call. The plan
 * reads the series table by column position, and its project step follows
 * from the `changes` operation, so a call whose operation equals the kept one
 * returns the kept plan whatever the source table's other columns are.
 */
export class ChangesPlan {
  #kept: { changes: InMemoryChanges<number>; plan: SharedInMemoryPlan } | null = null;

  /**
   * Builds a plan that detects changes in `value` along `along`, grouped by
   * `by`. The plan reads only those columns and returns the annotation
   * columns. `annotate` appends the annotations to `from` and preserves every
   * source row in its original order. `as` renames the appended columns. A
   * stationary series has no non-null `kind` annotation. The method reads the
   * clock once so every executor judges `provisional` against the same
   * instant.
   */
  plan(from: Table, options: ChangesOptions): PlannedChanges {
    const along = resolveSeriesAxis(from, options.along, EXPRESSION);
    const outputNames = resolveAppendedNames(
      from,
      IN_MEMORY_CHANGES_ANNOTATIONS,
      options.as,
      EXPRESSION,
    );
    const by = options.by ?? [];
    requireSeriesColumns(from, [options.value, ...by], EXPRESSION);

    const names = uniq([options.value, along, ...by]);
    const position = (name: string): number => names.indexOf(name);
    const changes: InMemoryChanges<number> = {
      value: position(options.value),
      along: position(along),
      by: by.map(position),
      // Liveness for `provisional`: only meaningful when the axis is the
      // table's own time axis, whose cells are epoch milliseconds.
      time_axis: timeAxisColumnOf(from) === along,
      now_parameter: 0,
      kinds: options.kinds ?? null,
      min_magnitude: options.minMagnitude ?? null,
      max_changes: options.maxChanges ?? null,
      min_segment_size: options.minSegmentSize ?? null,
      seasonality: options.seasonality ?? null,
      outputs: outputNames,
    };
    if (this.#kept === null || !sameChanges(this.#kept.changes, changes)) {
      this.#kept = {
        changes,
        plan: publishBoundInMemoryPlan({
          source: { external_table: { name: SERIES_TABLE, alias: null } },
          operations: [
            { changes },
            {
              project: {
                columns: outputNames.map((output, index) => ({
                  source: names.length + index,
                  output,
                })),
              },
            },
          ],
        }),
      };
    }
    return {
      plan: this.#kept.plan,
      parameters: [options.now ?? Date.now()],
      // Without the source's table meta: the operation reads none of it, and a
      // worker would otherwise receive its provenance tree.
      tables: new Map([[SERIES_TABLE, Table.fromColumns(columnsOf(from, names))]]),
      annotate: (result) =>
        Table.fromColumns(
          [...columnsOf(from, from.names), ...columnsOf(result, result.names)],
          from.meta,
        ),
    };
  }
}

/**
 * Whether both operations have equal fields, comparing array fields by
 * element. Every `InMemoryChanges` field is a primitive or an array of
 * primitives. `sameJsonValue` gives the same answer but costs about 0.3 us
 * more per call.
 */
function sameChanges(left: InMemoryChanges<number>, right: InMemoryChanges<number>): boolean {
  return (Object.keys(left) as (keyof InMemoryChanges<number>)[]).every((key) => {
    const a = left[key];
    const b = right[key];
    return (
      a === b ||
      (Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((value, index) => value === b[index]))
    );
  });
}

function columnsOf(table: Table, names: readonly string[]): [string, Column][] {
  return names.map((name) => [name, table.getChild(name)]);
}
