import type { InstalledRollupDefinition } from '@noemata/db/resources/installed_resources.ts';
import type { RollupRawRows } from '@noemata/frames/shared/db/resources/rollup_read.ts';
import { and } from '@noemata/sql/compile/narrowing.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QuerySelectNode,
} from '@noemata/sql/query_node.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { forEachExpressionRead } from '../expression_reads.ts';
import { ROLLUP_BUCKET, rollupBucket } from './rollup_measure_plan.ts';
import { UnknownRollupColumnError } from './unknown_rollup_column_error.ts';

/** A target column of a rollup and the expression over the source table's rows that computes it. */
interface RawColumn {
  readonly name: string;
  readonly definition: QueryExpressionNode;
  /** Whether the rollup groups by the column: a dimension or the bucket. */
  readonly grouped: boolean;
}

/**
 * Reads the columns of a ClickHouse rollup from the raw rows of its source
 * table, as the rollup's materialized view computes them: the dimensions and
 * the bucket of `grain` as group keys, and the stored states, from the rows
 * the rollup's filter keeps. A cascaded rollup reads the same rows, since its
 * definition is over the source table's columns.
 */
export class ClickHouseRollupRawRows implements RollupRawRows {
  readonly #source: string;
  readonly #definition: InstalledRollupDefinition;
  readonly #grain: TimeInterval;

  constructor(source: string, definition: InstalledRollupDefinition, grain: TimeInterval) {
    this.#source = source;
    this.#definition = definition;
    this.#grain = grain;
  }

  get timestamp(): QueryExpressionNode {
    return this.#definition.timestamp;
  }

  /**
   * The inner select computes each column under a generated name and groups
   * by the dimensions and the bucket; the outer select names the columns and
   * applies `where`, which ClickHouse resolves against those names. The
   * generated names avoid every name the definitions read, so a dimension
   * definition never shadows a physical column that a state reads.
   *
   * @throws {UnknownRollupColumnError} for a name in `columns` that the rollup does not store.
   */
  read(
    build: QueryBuilder,
    columns: readonly string[],
    where: readonly QueryExpressionNode[],
    rows: QueryExpressionNode,
  ): QuerySelectNode {
    const definition = this.#definition;
    const read = columns.map((name) => this.#column(name));
    const reserved = new Set(columns);
    forEachExpressionRead(
      [...read.map((column) => column.definition), ...definition.where],
      (node) => {
        if (node.is('identifier')) {
          const { body } = node.node;
          for (const part of typeof body === 'string' ? [body] : body) {
            reserved.add(part);
          }
        }
      },
    );
    let next = 0;
    const generated = read.map(() => {
      let name: string;
      do {
        name = `__nm_rollup_${next++}`;
      } while (reserved.has(name));
      return name;
    });
    let kept: QueryExpressionNode | undefined;
    for (const conjunct of definition.where) {
      kept = and(build, kept, conjunct);
    }
    let filter: QueryExpressionNode | undefined;
    for (const conjunct of where) {
      filter = and(build, filter, conjunct);
    }
    const groups = read.flatMap((column, index) =>
      column.grouped ? [build.ident(generated[index]!)] : [],
    );
    const inner = build.select({
      items: read.map((column, index) =>
        build.aliasedSelectItem(
          build.selectItem(column.definition),
          build.unqualifiedIdentifier(generated[index]!),
        ),
      ),
      from: build.ident(this.#source.split('.')),
      where: and(build, kept, rows)!,
      ...(groups.length === 0 ? {} : { group_by: groups }),
    });
    return build.select({
      items: read.map((column, index) =>
        build.aliasedSelectItem(
          build.selectItem(build.ident(generated[index]!)),
          build.unqualifiedIdentifier(column.name),
        ),
      ),
      from: inner,
      ...(filter === undefined ? {} : { where: filter }),
    });
  }

  #column(name: string): RawColumn {
    const definition = this.#definition;
    if (name === ROLLUP_BUCKET) {
      return {
        name,
        definition: rollupBucket(definition.timestamp, this.#grain),
        grouped: true,
      };
    }
    const dimension = definition.dimensions.find((candidate) => candidate.name === name);
    if (dimension !== undefined) {
      return { name, definition: dimension.definition, grouped: true };
    }
    const state = definition.states.find((candidate) => candidate.name === name);
    if (state !== undefined) {
      return { name, definition: state.definition, grouped: false };
    }
    throw new UnknownRollupColumnError(name);
  }
}
