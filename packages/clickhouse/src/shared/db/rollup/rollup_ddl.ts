import { SELECT_STAR, UTC } from '@noemata/sql/query_literals.ts';
import { CLICKHOUSE_INTERVAL_UNIT, clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { quoteIdentifierIfNeeded, quoteString } from '@noemata/clickhouse-sql/text.ts';
import type { ResourceOwner } from '@noemata/db/resources/installed_resources.ts';
import { and } from '@noemata/sql/compile/narrowing.ts';
import type {
  QueryExpressionNode,
  QueryIdentifierNode,
  QueryNode,
  QueryQueryExpressionNode,
  QueryRelationNode,
  QuerySelectItemNode,
} from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { resourceComment } from '../resources/resource_comment.ts';
import { quoteTable } from '../resources/resource_ledger.ts';
import type {
  ResourceStatement,
  ResourceStatementTemplate,
  ResourceTimeRange,
} from '../resources/resource_steps.ts';
import {
  readNames,
  selectsColumn,
  type ClickHouseRollupRowScalar,
  type ClickHouseRollupShape,
} from './rollup_shape.ts';
import { ROLLUP_BUCKET, rollupBucket } from './rollup_measure_plan.ts';

/** The `DateTime64` scale of milliseconds. */
const MILLISECOND_SCALE = q.cached.number(3);

/** Number of recent insert tokens retained for deduplication. */
const DEDUPLICATION_WINDOW = 1000;

const DAY_MS = 86_400_000;

/**
 * Settings shared by rollup statements. `transform_null_in = 0` matches
 * ClickHouse's default. The asterisk settings include source `MATERIALIZED`
 * and `ALIAS` columns in each {@link ROW_SCALARS} level. Rollup statements
 * omit `count_distinct_implementation` because their queries do not use
 * `count(DISTINCT …)`.
 */
const { count_distinct_implementation: _countDistinct, ...ROLLUP_PINNED_SETTINGS } =
  CLICKHOUSE_PINNED_SETTINGS;
const ROLLUP_SETTINGS: Readonly<Record<string, string | number>> = {
  ...ROLLUP_PINNED_SETTINGS,
  transform_null_in: 0,
  asterisk_include_materialized_columns: 1,
  asterisk_include_alias_columns: 1,
};

/**
 * Settings for the backfill, probe, and target-table creation. These also set
 * `session_timezone` and enable the analyzer.
 */
const INSTALLER_SETTINGS = settingsClause({ ...ROLLUP_SETTINGS, enable_analyzer: 1 });

/**
 * Settings ClickHouse applies when the materialized view runs on a source
 * insert. The inserting session still controls `session_timezone`,
 * `enable_analyzer`, and `short_circuit_function_evaluation`.
 * Shape validation rejects definitions that depend on the inserting session's
 * time zone. {@link ROW_SCALARS} resolves names consistently under both
 * analyzer modes.
 */
const VIEW_SETTINGS = settingsClause(
  Object.fromEntries(
    Object.entries(ROLLUP_SETTINGS).filter(([name]) => name !== 'session_timezone'),
  ),
);

/** Formats settings as comma-separated SQL assignments. */
function settingsClause(settings: Readonly<Record<string, string | number>>): string {
  return Object.entries(settings)
    .map(([name, value]) => `${name} = ${typeof value === 'string' ? `'${value}'` : value}`)
    .join(', ');
}

/** Holds each finer rollup row's bucket at the coarser grain. */
const COARSE_BUCKET = '__coarse_bucket';

/**
 * Selects dimensions, the time bucket, and stored states from source rows
 * that satisfy `where`, grouped by the dimensions and bucket.
 */
const SOURCE_SELECT = queryTemplate(
  'statement',
  {
    dimensions: { list: 'select_item' },
    bucket: 'expression',
    states: { list: 'select_item' },
    source: 'relation',
    where: 'expression',
    groups: { list: 'expression' },
  },
  ({ dimensions, bucket, states, source, where, groups }, tq) =>
    tq.select({
      items: [
        dimensions,
        tq.aliasedSelectItem(
          tq.selectItem(bucket),
          q.uncached.unqualifiedIdentifier(ROLLUP_BUCKET),
        ),
        states,
      ],
      from: source,
      where,
      group_by: [groups, q.uncached.ident(ROLLUP_BUCKET)],
    }),
);

/** {@link SOURCE_SELECT} over every source row. */
const SOURCE_SELECT_ALL = queryTemplate(
  'statement',
  {
    dimensions: { list: 'select_item' },
    bucket: 'expression',
    states: { list: 'select_item' },
    source: 'relation',
    groups: { list: 'expression' },
  },
  ({ dimensions, bucket, states, source, groups }, tq) =>
    tq.select({
      items: [
        dimensions,
        tq.aliasedSelectItem(
          tq.selectItem(bucket),
          q.uncached.unqualifiedIdentifier(ROLLUP_BUCKET),
        ),
        states,
      ],
      from: source,
      group_by: [groups, q.uncached.ident(ROLLUP_BUCKET)],
    }),
);

/**
 * Selects dimensions, the coarser bucket, and re-aggregated states from the
 * finer rollup rows in `coarse`.
 */
const CASCADE_SELECT = queryTemplate(
  'statement',
  {
    dimensions: { list: 'select_item' },
    states: { list: 'select_item' },
    coarse: 'relation',
    groups: { list: 'expression' },
  },
  ({ dimensions, states, coarse, groups }, tq) =>
    tq.select({
      items: [
        dimensions,
        tq.aliasedSelectItem(
          tq.selectItem(q.uncached.ident(COARSE_BUCKET)),
          q.uncached.unqualifiedIdentifier(ROLLUP_BUCKET),
        ),
        states,
      ],
      from: coarse,
      group_by: [groups, q.uncached.ident(COARSE_BUCKET)],
    }),
);

/** Selects finer rollup rows that satisfy `where` and adds their coarser bucket. */
const COARSE_ROWS = queryTemplate(
  'statement',
  { bucket: 'expression', target: 'relation', where: 'expression' },
  ({ bucket, target, where }, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        tq.aliasedSelectItem(
          tq.selectItem(bucket),
          q.uncached.unqualifiedIdentifier(COARSE_BUCKET),
        ),
      ],
      from: target,
      where,
    }),
);

/** {@link COARSE_ROWS} over every row of the finer rollup. */
const COARSE_ROWS_ALL = queryTemplate(
  'statement',
  { bucket: 'expression', target: 'relation' },
  ({ bucket, target }, tq) =>
    tq.select({
      items: [
        tq.selectStar(),
        tq.aliasedSelectItem(
          tq.selectItem(bucket),
          q.uncached.unqualifiedIdentifier(COARSE_BUCKET),
        ),
      ],
      from: target,
    }),
);

/**
 * Selects every source column except the level's scalar names, then selects
 * each scalar under its name. A scalar replaces a same-named physical column.
 */
const ROW_SCALARS = queryTemplate(
  'statement',
  { columns: 'expression', scalars: { list: 'select_item' }, source: 'relation' },
  ({ columns, scalars, source }, tq) =>
    tq.select({ items: [tq.selectItem(columns), scalars], from: source }),
);

/** Rows at or after the instant `from`, such as a cutover or the start of a range. */
const AT_OR_AFTER = queryTemplate(
  { time: 'expression', from: 'expression' },
  ({ time, from }, tq) => tq.binary(time, { greater_than_or_equal: {} }, from),
);

/** Rows before the instant `to`, the end of a half-open range. */
const BEFORE = queryTemplate({ time: 'expression', to: 'expression' }, ({ time, to }, tq) =>
  tq.binary(time, { less_than: {} }, to),
);

/** Epoch milliseconds as a UTC `DateTime64(3)`. */
function instantNode(ms: number): QueryExpressionNode {
  if (!Number.isSafeInteger(ms)) {
    throw new RangeError(`Expected whole milliseconds, got ${ms}`);
  }
  return q.uncached.call('fromUnixTimestamp64Milli', [
    q.uncached.call('toInt64', [q.uncached.number(ms)]),
    UTC,
  ]);
}

/** Returns the source table for a rollup. */
function sourceTable(shape: ClickHouseRollupShape): string {
  return 'table' in shape.source ? shape.source.table.name : shape.source.rollup.target;
}

/** Returns the source time column for a rollup. */
function sourceTime(shape: ClickHouseRollupShape): QueryIdentifierNode {
  return q.uncached.ident('table' in shape.source ? shape.source.table.timestamp : ROLLUP_BUCKET);
}

/** Renders a rollup query. Rollup statements bind no parameters. */
function render(node: QueryNode): string {
  return clickhouseDialect.render(node).sql;
}

/** Returns a possibly database-qualified table name as an identifier. */
function tableIdentifier(name: string): QueryIdentifierNode {
  return q.uncached.ident(name.split('.'));
}

/**
 * The rollup query of `shape` over the source rows that every condition of
 * `bounds` keeps, such as a cutover or a range.
 */
type RollupQuery = (bounds: readonly QueryExpressionNode[]) => QueryQueryExpressionNode;

/** The rollup query of `shape`; the parts every bound shares are built once. */
function rollupQuery(shape: ClickHouseRollupShape): RollupQuery {
  const bucket = rollupBucket(sourceTime(shape), shape.grain);
  const dimensions = shape.dimensions.map((dimension) =>
    selectsColumn(dimension)
      ? q.uncached.selectItem(q.uncached.ident(dimension.name))
      : q.uncached.aliasedSelectItem(
          q.uncached.selectItem(dimension.insert),
          q.uncached.unqualifiedIdentifier(dimension.name),
        ),
  );
  const states = shape.columns.map((stored) =>
    q.uncached.aliasedSelectItem(
      q.uncached.selectItem(stored.insert),
      q.uncached.unqualifiedIdentifier(stored.name),
    ),
  );
  const groups = shape.dimensions.map((dimension) => q.uncached.ident(dimension.name));
  if ('table' in shape.source) {
    const source = withRowScalars(shape.source.table.name, shape.rowScalars);
    return (bounds) => {
      const where = bounds.reduce<QueryExpressionNode | undefined>(
        (left, right) => and(q.uncached, left, right),
        shape.rowWhere,
      );
      return where === undefined
        ? SOURCE_SELECT_ALL.bind({ dimensions, bucket, states, source, groups })
        : SOURCE_SELECT.bind({ dimensions, bucket, states, source, where, groups });
    };
  }
  const target = tableIdentifier(shape.source.rollup.target);
  return (bounds) => {
    const where = bounds.reduce<QueryExpressionNode | undefined>(
      (left, right) => and(q.uncached, left, right),
      undefined,
    );
    return CASCADE_SELECT.bind({
      dimensions,
      states,
      coarse:
        where === undefined
          ? COARSE_ROWS_ALL.bind({ bucket, target })
          : COARSE_ROWS.bind({ bucket, target, where }),
      groups,
    });
  };
}

/**
 * Builds one subquery per dependency level of `scalars` (see
 * {@link ROW_SCALARS}). Later levels read columns from the preceding level,
 * independent of analyzer and alias-preference settings.
 */
function withRowScalars(
  table: string,
  scalars: readonly ClickHouseRollupRowScalar[],
): QueryRelationNode {
  const levels: ClickHouseRollupRowScalar[][] = [];
  const levelOf = new Map<string, number>();
  for (const scalar of scalars) {
    const read = [...readNames(scalar.expression)]
      .filter((name) => name !== scalar.name)
      .map((name) => levelOf.get(name) ?? -1);
    const level = Math.max(-1, ...read) + 1;
    levelOf.set(scalar.name, level);
    (levels[level] ??= []).push(scalar);
  }
  return levels.reduce<QueryRelationNode>(
    (source, level) =>
      ROW_SCALARS.bind({
        // The query IR has no `* EXCEPT`; the text names only identifiers.
        columns: q.uncached.syntax.expression(
          `* EXCEPT (${level.map((scalar) => quoteIdentifierIfNeeded(scalar.name)).join(', ')})`,
        ),
        scalars: level.map((scalar) =>
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(scalar.expression),
            q.uncached.unqualifiedIdentifier(scalar.name),
          ),
        ),
        source,
      }),
    tableIdentifier(table),
  );
}

/**
 * Returns `name` with its non-string `LowCardinality` wrapper removed. The
 * dimension type comes from `toTypeName`, which ClickHouse folds to a constant.
 */
function storedDimension(name: string): QuerySelectItemNode {
  const type = q.uncached.call('toTypeName', [q.uncached.ident(name)]);
  const numeric = q.uncached.binary(
    q.uncached.call('startsWith', [type, q.uncached.string('LowCardinality(')]),
    { and: {} },
    q.uncached.unary(
      { not: {} },
      q.uncached.call('match', [
        type,
        q.uncached.string('^LowCardinality[(](Nullable[(])?(Fixed)?String'),
      ]),
    ),
  );
  const unwrapped = q.uncached.call('substring', [
    type,
    q.uncached.number(16),
    q.uncached.binary(q.uncached.call('length', [type]), { subtract: {} }, q.uncached.number(16)),
  ]);
  return q.uncached.aliasedSelectItem(
    q.uncached.selectItem(
      q.uncached.call('CAST', [
        q.uncached.ident(name),
        q.uncached.call('if', [numeric, unwrapped, type]),
      ]),
    ),
    q.uncached.unqualifiedIdentifier(name),
  );
}

/**
 * Builds the target table statement from the rollup query's column types.
 * {@link storedDimension} removes non-string `LowCardinality` wrappers from
 * dimension types. Nullable dimension types are preserved. The sorting key
 * accepts nullable columns.
 */
export function renderRollupTarget(shape: ClickHouseRollupShape): ResourceStatement {
  const orderBy = [
    ...shape.dimensions.map((dimension) => quoteIdentifierIfNeeded(dimension.name)),
    ROLLUP_BUCKET,
  ];
  const columns = render(
    q.uncached.select({
      items: [
        ...shape.dimensions.map((dimension) => storedDimension(dimension.name)),
        q.uncached.selectItem(q.uncached.ident(ROLLUP_BUCKET)),
        ...shape.columns.map((stored) => q.uncached.selectItem(q.uncached.ident(stored.name))),
      ],
      from: rollupQuery(shape)([]),
    }),
  );
  const ttl = shape.retention === undefined ? '' : ` TTL ${retentionTTL(shape.retention)}`;
  return {
    sql:
      `CREATE TABLE ${quoteTable(shape.target)} ENGINE = AggregatingMergeTree ` +
      `PARTITION BY toDate(${ROLLUP_BUCKET}) ORDER BY (${orderBy.join(', ')})${ttl} ` +
      `SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = ${DEDUPLICATION_WINDOW} ` +
      `EMPTY AS ${columns} ` +
      `SETTINGS ${INSTALLER_SETTINGS}`,
    description: `Create the rollup table ${shape.target}`,
    grants: [
      { privilege: 'CREATE TABLE', table: shape.target },
      { privilege: 'SELECT', table: sourceTable(shape) },
    ],
  };
}

/** Builds the TTL expression for a retention interval. */
function retentionTTL(retention: TimeInterval): string {
  return (
    `toDateTime(${ROLLUP_BUCKET}) + INTERVAL ${retention.value} ` +
    `${CLICKHOUSE_INTERVAL_UNIT[retention.unit]}`
  );
}

/** Builds the statement that sets or removes the target table's TTL. */
export function renderRollupRetention(shape: ClickHouseRollupShape): ResourceStatement {
  const target = quoteTable(shape.target);
  return shape.retention === undefined
    ? {
        sql: `ALTER TABLE ${target} REMOVE TTL`,
        description: `Remove the retention of ${shape.target}`,
        grants: [{ privilege: 'ALTER MODIFY TTL', table: shape.target }],
      }
    : {
        sql: `ALTER TABLE ${target} MODIFY TTL ${retentionTTL(shape.retention)} SETTINGS mutations_sync = 2`,
        description: `Keep ${shape.retention.value} ${shape.retention.unit} of ${shape.target}`,
        grants: [{ privilege: 'ALTER MODIFY TTL', table: shape.target }],
      };
}

/** Builds the statement that records `owner` as the comment of the target table. */
export function renderRollupComment(
  shape: ClickHouseRollupShape,
  owner: ResourceOwner,
): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(shape.target)} MODIFY COMMENT ${quoteString(resourceComment(owner))}`,
    description: `Record resource "${owner.declaration}" as the owner of ${shape.target}`,
    grants: [{ privilege: 'ALTER MODIFY COMMENT', table: shape.target }],
  };
}

/**
 * Builds a materialized view statement for source rows at or after a cutover.
 */
export function renderRollupMaterializedView(
  shape: ClickHouseRollupShape,
): ResourceStatementTemplate<number> {
  const query = rollupQuery(shape);
  const time = sourceTime(shape);
  return {
    sql: (cutoverMs) =>
      `CREATE MATERIALIZED VIEW ${quoteTable(shape.materializedView)} ` +
      `TO ${quoteTable(shape.target)} AS ` +
      render(query([AT_OR_AFTER.bind({ time, from: instantNode(cutoverMs) })])) +
      ` SETTINGS ${VIEW_SETTINGS}`,
    description: `Feed ${shape.target} through ${shape.materializedView} from rows at or after the cutover`,
    grants: [
      { privilege: 'CREATE VIEW', table: shape.materializedView },
      { privilege: 'SELECT', table: sourceTable(shape) },
      { privilege: 'INSERT', table: shape.target },
    ],
  };
}

/** Builds a `DROP VIEW` or `DROP TABLE` statement for `name`. */
export function dropStatement(
  kind: 'VIEW' | 'TABLE',
  name: string,
  description: string,
): ResourceStatement {
  return {
    sql: `DROP ${kind} IF EXISTS ${quoteTable(name)}`,
    description,
    grants: [{ privilege: kind === 'VIEW' ? 'DROP VIEW' : 'DROP TABLE', table: name }],
  };
}

/** Time range read by the view query probe. */
const PROBE_WINDOW_MS = 3_600_000;

/** Maximum source rows read by the view query probe. */
const PROBE_MAX_ROWS = 1_000_000;

/** The start of the probe's window: {@link PROBE_WINDOW_MS} before the server's clock. */
const PROBE_START = q.uncached.binary(
  q.uncached.call('now64', [MILLISECOND_SCALE, UTC]),
  { subtract: {} },
  q.uncached.call('toIntervalMillisecond', [q.uncached.number(PROBE_WINDOW_MS)]),
);

/**
 * Builds a query that checks the materialized view against up to
 * {@link PROBE_MAX_ROWS} recent source rows.
 */
export function renderRollupProbe(shape: ClickHouseRollupShape): ResourceStatement {
  const bound = AT_OR_AFTER.bind({ time: sourceTime(shape), from: PROBE_START });
  return {
    sql:
      `${render(rollupQuery(shape)([bound]))} ` +
      `SETTINGS max_rows_to_read = ${PROBE_MAX_ROWS}, read_overflow_mode = 'break', ` +
      `${INSTALLER_SETTINGS} FORMAT Null`,
    description: `Run the query of ${shape.materializedView} over the last hour of ${sourceTable(shape)}`,
    grants: [{ privilege: 'SELECT', table: sourceTable(shape) }],
  };
}

/** Returns conditions for source rows in the half-open range `range`. */
function rangeBounds(
  shape: ClickHouseRollupShape,
  range: ResourceTimeRange,
): readonly QueryExpressionNode[] {
  const time = sourceTime(shape);
  return [
    AT_OR_AFTER.bind({ time, from: instantNode(range.fromMs) }),
    BEFORE.bind({ time, to: instantNode(range.toMs) }),
  ];
}

/** Returns backfill settings and a deduplication token for `target` and `range`. */
function backfillSettings(target: string, { fromMs, toMs }: ResourceTimeRange): string {
  return (
    ` SETTINGS insert_deduplication_token = '${target}:${fromMs}:${toMs}', ` + INSTALLER_SETTINGS
  );
}

/**
 * Builds an insert for source rows in a range with a deduplication token.
 */
export function renderRollupBackfill(
  shape: ClickHouseRollupShape,
): ResourceStatementTemplate<ResourceTimeRange> {
  const query = rollupQuery(shape);
  return {
    sql: (range) =>
      `INSERT INTO ${quoteTable(shape.target)} ` +
      render(query(rangeBounds(shape, range))) +
      backfillSettings(shape.target, range),
    description: `Backfill ${shape.target} from ${sourceTable(shape)}`,
    grants: [
      { privilege: 'SELECT', table: sourceTable(shape) },
      { privilege: 'INSERT', table: shape.target },
    ],
  };
}

/**
 * Builds a backfill chunk for a cascade that reads its finer rollup from
 * `splitMs` on and the view table through `tableShape` before it. A chunk
 * that spans `splitMs` reads both, each for its part of the chunk.
 */
export function renderCascadeBackfill(
  shape: ClickHouseRollupShape,
  tableShape: ClickHouseRollupShape,
  splitMs: number,
): ResourceStatementTemplate<ResourceTimeRange> {
  const fromRollup = rollupQuery(shape);
  const fromTable = rollupQuery(tableShape);
  return {
    sql: (range) => {
      const { fromMs, toMs } = range;
      const parts = [
        ...(fromMs < splitMs
          ? [fromTable(rangeBounds(tableShape, { fromMs, toMs: Math.min(toMs, splitMs) }))]
          : []),
        ...(toMs > splitMs
          ? [fromRollup(rangeBounds(shape, { fromMs: Math.max(fromMs, splitMs), toMs }))]
          : []),
      ];
      const select =
        parts.length === 1
          ? parts[0]!
          : q.uncached.select({
              items: [SELECT_STAR],
              from: q.uncached.setOperation({
                left: parts[0]!,
                operator: { union: {} },
                quantifier: { all: {} },
                right: parts[1]!,
              }),
            });
      return (
        `INSERT INTO ${quoteTable(shape.target)} ${render(select)}` +
        backfillSettings(shape.target, range)
      );
    },
    description: `Backfill ${shape.target} from ${sourceTable(shape)} from ${new Date(splitMs).toISOString()} on and from ${sourceTable(tableShape)} before`,
    grants: [
      { privilege: 'SELECT', table: sourceTable(shape) },
      { privilege: 'SELECT', table: sourceTable(tableShape) },
      { privilege: 'INSERT', table: shape.target },
    ],
  };
}

/**
 * Selects, for each partition `partition` of the source rows that satisfy
 * `where`, the numbers of the UTC days from `first` to `last` as `day`.
 */
const PARTITION_UTC_DAYS = queryTemplate(
  'statement',
  {
    first: 'expression',
    last: 'expression',
    source: 'relation',
    where: 'expression',
    partition: 'expression',
  },
  ({ first, last, source, where, partition }, tq) =>
    tq.select({
      items: [
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.call('arrayJoin', [
              tq.call('range', [first, tq.binary(last, { add: {} }, q.uncached.number(1))]),
            ]),
          ),
          q.uncached.unqualifiedIdentifier('day'),
        ),
      ],
      from: source,
      where,
      group_by: [partition],
    }),
);

/** Selects `start` as `from_ms` for each `day` of `days` that satisfies `where`. */
const BACKFILL_DAYS = queryTemplate(
  'statement',
  { start: 'expression', days: 'relation', where: 'expression' },
  ({ start, days, where }, tq) =>
    tq.select({
      items: [
        tq.aliasedSelectItem(tq.selectItem(start), q.uncached.unqualifiedIdentifier('from_ms')),
      ],
      from: days,
      where,
      group_by: [q.uncached.ident('day')],
    }),
);

/**
 * Builds a query that returns `from_ms` for each UTC day with source rows below
 * `toMs`. The rollup's retention limits the date range. When `finer` is set,
 * the query splits the range between `shape` and `finer.shape` at
 * `heldFromMs`.
 *
 * The query groups by `toDate` of the time column, which is a date in the
 * column's time zone. `session_timezone` does not affect a column that declares
 * its own time zone. ClickHouse answers the grouping from partition metadata
 * when the table uses the same partition expression. Each date spans at most
 * two UTC days, so expanding the UTC days of its minimum and maximum timestamps
 * returns exactly the UTC days that contain its rows. The filter includes one
 * `toDate` day on either side of the UTC range because every time zone's offset
 * from UTC is less than a day.
 */
export function renderRollupBackfillDays(
  shape: ClickHouseRollupShape,
  finer: { shape: ClickHouseRollupShape; heldFromMs: number } | null,
): ResourceStatementTemplate<{ toMs: number; nowMs: number }> {
  const retentionMs = shape.retention === undefined ? null : intervalToMs(shape.retention);
  const days = (source: ClickHouseRollupShape, fromMs: number | null, toMs: number) => {
    const time = sourceTime(source);
    const partition = q.uncached.call('toDate', [time]);
    const utcDay = (instant: QueryExpressionNode) =>
      q.uncached.call('toUInt32', [q.uncached.call('toDate', [instant, UTC])]);
    const dayStart = q.uncached.binary(
      q.uncached.ident('day'),
      { multiply: {} },
      q.uncached.number(DAY_MS),
    );
    return BACKFILL_DAYS.bind({
      start:
        fromMs === null
          ? dayStart
          : q.uncached.call('greatest', [dayStart, q.uncached.number(fromMs)]),
      days: PARTITION_UTC_DAYS.bind({
        first: utcDay(q.uncached.call('min', [time])),
        last: utcDay(q.uncached.call('max', [time])),
        source: tableIdentifier(sourceTable(source)),
        where: and(
          q.uncached,
          fromMs === null
            ? undefined
            : q.uncached.binary(
                partition,
                { greater_than_or_equal: {} },
                dayLiteral(fromMs - DAY_MS),
              ),
          q.uncached.binary(partition, { less_than_or_equal: {} }, dayLiteral(toMs - 1 + DAY_MS)),
        )!,
        partition,
      }),
      where: and(
        q.uncached,
        fromMs === null
          ? undefined
          : q.uncached.binary(
              q.uncached.binary(dayStart, { add: {} }, q.uncached.number(DAY_MS)),
              { greater_than: {} },
              q.uncached.number(fromMs),
            ),
        q.uncached.binary(dayStart, { less_than: {} }, q.uncached.number(toMs)),
      )!,
    });
  };
  return {
    sql: ({ toMs, nowMs }) => {
      const fromMs =
        retentionMs === null
          ? null
          : Math.ceil((Math.max(toMs, nowMs) - retentionMs) / shape.grainMs) * shape.grainMs;
      const splitMs =
        finer === null || finer.heldFromMs >= toMs
          ? toMs
          : Math.max(finer.heldFromMs, fromMs ?? finer.heldFromMs);
      const [first, ...rest] = [
        days(shape, fromMs, splitMs),
        ...(finer !== null && splitMs < toMs ? [days(finer.shape, splitMs, toMs)] : []),
      ];
      return render(
        rest.reduce<QueryQueryExpressionNode>(
          (left, right) =>
            q.uncached.setOperation({
              left,
              operator: { union: {} },
              quantifier: { all: {} },
              right,
            }),
          first!,
        ),
      );
    },
    description:
      `Find the days of ${sourceTable(shape)}` +
      (finer === null ? '' : ` and ${sourceTable(finer.shape)}`) +
      ' to backfill',
    grants: [
      { privilege: 'SELECT', table: sourceTable(shape) },
      ...(finer === null
        ? []
        : [{ privilege: 'SELECT' as const, table: sourceTable(finer.shape) }]),
    ],
  };
}

/** Returns the UTC day of `ms` as a `YYYY-MM-DD` string literal. */
function dayLiteral(ms: number): QueryExpressionNode {
  return q.uncached.string(new Date(ms).toISOString().slice(0, 10));
}

/** Builds a stable view statement for the rollup target. */
export function renderRollupStableView(shape: ClickHouseRollupShape): ResourceStatement {
  return {
    sql: `CREATE OR REPLACE VIEW ${quoteTable(shape.stable)} AS SELECT * FROM ${quoteTable(shape.target)}`,
    description: `Point ${shape.stable} at ${shape.target}`,
    grants: [
      { privilege: 'CREATE VIEW', table: shape.stable },
      { privilege: 'DROP VIEW', table: shape.stable },
      { privilege: 'SELECT', table: shape.target },
    ],
  };
}
