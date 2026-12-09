import type { InternedMark, MarkedFields, MarkedVariants } from '@noemata/sql/interned_mark.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryExpressionNode,
  type QuerySelectListItemNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Table } from '@noemata/table/table.ts';
import { ALERT_LEVEL_SEVERITY } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import {
  NODE_QUERY_SOURCE,
  nodeQueryExpression,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { EMIT_SOURCE_QUERY, type EmitSourceItems } from '../../effects/prepared_emit.ts';
import { CHANGES_COLUMNS } from './changes_evaluation.ts';
import { ALERT_PRESENT_COLUMN, ALERT_TRANSITION_COLUMNS } from './alert_columns.ts';
import { detectionColumnItems } from './detection_column_items.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';

/** A case over `operand` mapping each alert level to its severity, else `otherwise`. */
const levelSeverity = (
  build: QueryBuilder,
  operand: QueryExpressionNode,
  otherwise: QueryExpressionNode,
): QueryExpressionNode =>
  build.simpleCase(
    operand,
    Object.entries(ALERT_LEVEL_SEVERITY).map(([level, value]) => ({
      when: build.string(level),
      then: build.string(value),
    })),
    otherwise,
  );

const INFO = q.cached.string('info');
/** The severity of a changes finding: its own severity level, else `info`. */
const CHANGES_SEVERITY = levelSeverity(q.cached, q.cached.ident(CHANGES_COLUMNS.severity), INFO);

/** `severity AS severity` of each severity a source derives. */
const SEVERITY_ITEMS = {
  info: q.cached.selectItemAs('severity', INFO),
  changes: q.cached.selectItemAs('severity', CHANGES_SEVERITY),
  transition: q.cached.selectItemAs('severity', q.cached.ident(ALERT_TRANSITION_COLUMNS.severity)),
  level: q.cached.selectItemAs('severity', levelSeverity(q.cached, q.cached.ident('level'), INFO)),
  changesLevel: q.cached.selectItemAs(
    'severity',
    levelSeverity(q.cached, q.cached.ident('level'), CHANGES_SEVERITY),
  ),
} as const;

/** `'<kind>' AS detection_kind` of each detection kind. */
const DETECTION_KIND_ITEMS: Readonly<Record<DetectionKind, QueryAliasedSelectItemNode>> = {
  extract: kindItem(q.cached, 'extract'),
  threshold: kindItem(q.cached, 'threshold'),
  changes: kindItem(q.cached, 'changes'),
  appears: kindItem(q.cached, 'appears'),
  value_change: kindItem(q.cached, 'value_change'),
  disappears: kindItem(q.cached, 'disappears'),
  burn_rate: kindItem(q.cached, 'burn_rate'),
};

function kindItem(build: QueryBuilder, kind: DetectionKind): QueryAliasedSelectItemNode {
  return build.selectItemAs('detection_kind', build.string(kind));
}

const ALERT_TRANSITION_ITEM = q.cached.selectItemAs('alert_transition', q.cached.ident('kind'));
const HAS_DATA_ITEM = q.cached.selectItemAs(
  'has_data',
  q.cached.unary({ not: {} }, q.cached.isNull(q.cached.ident(ALERT_PRESENT_COLUMN))),
);

/** The detection columns an emit source of `kind` adds to a table with the columns `names`. */
function detectionItems(
  names: readonly string[],
  kind: DetectionKind,
  alerting: boolean,
): QueryAliasedSelectItemNode[] {
  const has = (name: string) => names.includes(name);
  const preserveSource = kind === 'extract';
  const changes = kind === 'changes';
  const severity = has(ALERT_TRANSITION_COLUMNS.severity)
    ? SEVERITY_ITEMS.transition
    : has('level')
      ? changes
        ? SEVERITY_ITEMS.changesLevel
        : SEVERITY_ITEMS.level
      : changes
        ? SEVERITY_ITEMS.changes
        : SEVERITY_ITEMS.info;
  return [
    ...(!preserveSource || !has('detection_kind') ? [DETECTION_KIND_ITEMS[kind]] : []),
    ...(!preserveSource || !has('severity') ? [severity] : []),
    ...(alerting ? [ALERT_TRANSITION_ITEM] : []),
    ...(alerting && !has('has_data') ? [HAS_DATA_ITEM] : []),
  ];
}

/** The columns that an emit source of a kind other than `extract` replaces with its detection columns. */
const REPLACED_COLUMNS: readonly string[] = ['detection_kind', 'alert_transition', 'severity'];

/**
 * The items an emit source of `kind` copies of a table with the columns
 * `names`: `*` when the source replaces none of them, so tables that differ
 * in their columns share the statement, and otherwise each column it keeps,
 * in order, built with `build`.
 */
function copiedItems(
  build: QueryBuilder,
  names: readonly string[],
  kind: DetectionKind,
): readonly QuerySelectListItemNode[] {
  if (kind === 'extract' || !names.some((name) => REPLACED_COLUMNS.includes(name))) {
    return [SELECT_STAR];
  }
  return detectionColumnItems(
    build,
    names.filter((name) => !REPLACED_COLUMNS.includes(name)),
  );
}

/** The emit source of a table whose columns a detection instance knows when it is constructed. */
export interface BoundEmitSource {
  /** The table's columns, in order. */
  readonly columns: readonly string[];
  /** The table's columns, then the detection columns. */
  readonly items: EmitSourceItems;
}

/**
 * The emit source of one emit site of a detection: the public SQL names
 * available to its recommendation and emit expressions, which are the
 * table's columns, then the detection columns of the site's kind and
 * alerting. External variant: `bound` holds the items of the columns a
 * detection instance knows when it is constructed; `fromData` is a table
 * whose columns come from data, such as an extract that selects `*`, and
 * each run builds its items.
 */
export type DetectionEmitSource =
  | { readonly bound: BoundEmitSource }
  | { readonly fromData: { readonly kind: DetectionKind; readonly alerting: boolean } };

/** Passes the items of `source` to `mark`. The columns are names. */
function markBoundEmitSource(
  { items }: MarkedFields<BoundEmitSource, { columns: 'skip'; items: 'mark' }>,
  mark: InternedMark,
): void {
  mark.node(items);
}

/** Accepts a source from data, which holds its kind and a boolean. */
function skipEmitSourceFromData(
  _fromData: MarkedFields<
    Extract<DetectionEmitSource, { fromData: unknown }>['fromData'],
    { kind: 'skip'; alerting: 'skip' }
  >,
): void {}

/** Passes the items of a bound `source` to `mark`. A source from data holds no node. */
export function markDetectionEmitSource(
  source: MarkedVariants<DetectionEmitSource, { bound: 'mark'; fromData: 'skip' }>,
  mark: InternedMark,
): void {
  if ('bound' in source) {
    markBoundEmitSource(source.bound, mark);
  } else {
    skipEmitSourceFromData(source.fromData);
  }
}

/**
 * The emit source of `kind` over a table with the columns `columns`, or
 * over a table whose columns come from data for `null`. A detection
 * instance builds it when it is constructed.
 */
export function detectionEmitSource(
  build: QueryBuilder,
  kind: DetectionKind,
  alerting: boolean,
  columns: readonly string[] | null,
): DetectionEmitSource {
  if (columns === null) {
    return { fromData: { kind, alerting } };
  }
  return {
    bound: {
      columns,
      items: build.nodeList([
        ...copiedItems(build, columns, kind),
        ...detectionItems(columns, kind, alerting),
      ]),
    },
  };
}

/**
 * The bound emit source of `source` over `table`. Throws a `TypeError`
 * when `table` has other columns than the bound source. A source from data
 * builds the items of `table`'s columns ({@link uncachedEmitSource}).
 */
export function emitSourceOver(source: DetectionEmitSource, table: Table): BoundEmitSource {
  if ('bound' in source) {
    expectEmitColumns(source.bound.columns, table);
    return source.bound;
  }
  return uncachedEmitSource(source.fromData, table);
}

/**
 * The emit source of `kind` over `table`'s columns with uncached items, for
 * a table whose columns come from data: the only emit items a run builds.
 */
export function uncachedEmitSource(
  { kind, alerting }: { readonly kind: DetectionKind; readonly alerting: boolean },
  table: Table,
): BoundEmitSource {
  const columns = table.names;
  return {
    columns,
    items: q.uncached.nodeList([
      ...copiedItems(q.uncached, columns, kind),
      ...detectionItems(columns, kind, alerting),
    ]),
  };
}

/** Throws a `TypeError` when `table`'s columns are not `columns` in order. */
export function expectEmitColumns(columns: readonly string[], table: Table): void {
  const names = table.names;
  if (names.length !== columns.length || names.some((name, index) => name !== columns[index])) {
    throw new TypeError(
      `A detection emit was built for the columns ${columns.join(', ')}, but its table has ${names.join(', ')}.`,
    );
  }
}

/** The emit source expression of `source` over `table`. */
export function emitSourceExpression(source: DetectionEmitSource, table: Table): Expression {
  const { items } = emitSourceOver(source, table);
  return nodeQueryExpression({
    query: EMIT_SOURCE_QUERY,
    tables: [[NODE_QUERY_SOURCE, expr('@expr/raw', constantSource(table))]],
    arguments: items,
  });
}
