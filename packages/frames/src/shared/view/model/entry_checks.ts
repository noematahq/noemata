import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { levelReferences, referencedNames } from '@noemata/sql/compile/references.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import { ViewResolutionError } from '../resolve/view_resolution_error.ts';
import type { ViewRelationNode, ViewRelationEntry } from './view_relation_node.ts';
import { ViewMeasureScalarNode, type ViewScalarNode } from './view_scalar_node.ts';

/** An authored node of an entry and the field it was authored in. */
interface EntryNode {
  field: string;
  node: QueryExpressionNode;
}

/** The nodes `entry` authors, by field. */
export function entryNodes(entry: ViewRelationEntry): EntryNode[] {
  const nodes: EntryNode[] = entry.where.map((node) => ({ field: 'where', node }));
  if (entry.timestamp !== undefined) {
    nodes.push({ field: 'timestamp', node: entry.timestamp });
  }
  const { timeseries } = entry;
  if (timeseries !== undefined) {
    timeseries.identity?.forEach((node, index) =>
      nodes.push({ field: `identity[${index}]`, node }),
    );
    if (timeseries.accumulationStart !== undefined) {
      nodes.push({ field: 'accumulation_start', node: timeseries.accumulationStart });
    }
    timeseries.descriptive?.forEach((node, index) =>
      nodes.push({ field: `descriptive[${index}]`, node }),
    );
  }
  for (const [name, definition] of entry.scalars) {
    nodes.push({ field: `with.${name}`, node: scalarNode(definition) });
  }
  for (const [name, definition] of entry.params) {
    nodes.push({ field: `params.${name}`, node: scalarNode(definition) });
  }
  return nodes;
}

/** Returns the expression node or measure node held by a scalar. */
function scalarNode(scalar: ViewScalarNode): QueryExpressionNode {
  return scalar instanceof ViewMeasureScalarNode ? scalar.measure : scalar.expression;
}

/**
 * Throws `unparsed_sql` when authored SQL in `node` does not parse with
 * `parser`, located at the nearest authored node that encloses the text.
 */
export function assertParses(
  table: string,
  field: string,
  node: QueryNode,
  parser: QueryParser,
): void {
  assertNodeParses(node, { table, field, parser });
}

/** The table and field whose authored SQL {@link assertNodeParses} checks, and the parser it checks with. */
interface ParseCheck {
  readonly table: string;
  readonly field: string;
  readonly parser: QueryParser;
}

/** {@link assertParses} for `node` under `check`; returns `false` for `someChild`. */
function assertNodeParses(node: QueryNode, check: ParseCheck): boolean {
  if (node.kind === 'authored') {
    try {
      assertNodeParses(node.body.expression, check);
    } catch (error) {
      if (ViewResolutionError.is(error)) {
        error.at(node.body.pointer);
      }
      throw error;
    }
    return false;
  }
  const { parser } = check;
  try {
    if (node.kind === 'syntax') {
      if (node.body.syntax.position === 'expression') {
        // The leaf of an interned syntax keeps the reading; the text of any other leaf is parsed here.
        parser.parseExpressionOrThrow(
          node.body.syntax.table?.cached ?? q.uncached,
          node.text,
          node.body.parameters,
        );
      }
      return false;
    }
  } catch (error) {
    if (QueryParseError.is(error)) {
      throw new ViewResolutionError(
        { kind: 'unparsed_sql', table: check.table, field: check.field, message: error.message },
        { cause: error },
      );
    }
    throw error;
  }
  return node.someChild(assertNodeParses, check);
}

/** Includes nested subqueries, whose column reads can also be shadowed. */
const COLUMN_READS = {
  levels: 'all',
  values: 'leaf_and_joined',
  relations: 'leaf_and_joined',
} as const;

/**
 * Throws `shadowed_column` when a scalar in `entry` matches a column read in
 * `base`'s chain. ClickHouse resolves the read to the scalar alias. Names that
 * the chain leaves unbound as parameters are exempt because R3 binds them.
 */
export function assertNoShadowedColumn(
  table: string,
  base: ViewRelationNode,
  entry: ViewRelationEntry,
): void {
  if (entry.scalars.size === 0) {
    return;
  }
  const names = new Set<string>();
  for (const name of entry.scalars.keys()) {
    if (!base.scalars.has(name) && !base.parameters.includes(name)) {
      names.add(name);
    }
  }
  if (names.size === 0) {
    return;
  }
  if (!readsAny(base.columnReads, names)) {
    return;
  }
  // Name the scalar that the earliest node of the chain reads, in the order of `names`.
  for (const node of chainNodes(base)) {
    const reads = nodeColumnReads(node, base.dialect.query);
    for (const name of names) {
      if (reads.has(name)) {
        throw new ViewResolutionError({ kind: 'shadowed_column', table, name });
      }
    }
  }
}

/** Whether `reads` holds one of `names`. */
function readsAny(reads: ReadonlySet<string>, names: ReadonlySet<string>): boolean {
  for (const name of names) {
    if (reads.has(name)) {
      return true;
    }
  }
  return false;
}

/**
 * The column names the nodes of `table`'s chain read in its dialect, nested
 * subqueries included, with each qualified read also as its leaf. A table
 * keeps them as {@link ViewRelationNode.columnReads}. A table with its base's
 * timestamp and series shape reads its base's names and those of the
 * predicates, parameter bindings, and scalars its entry adds; any other
 * table reads every node of its chain.
 */
export function chainColumnReads(table: ViewRelationNode): ReadonlySet<string> {
  const { base, entry } = table;
  const parser = table.dialect.query;
  if (
    base === undefined ||
    table.timestamp !== base.timestamp ||
    table.timeseries !== base.timeseries
  ) {
    const reads = new Set<string>();
    for (const node of chainNodes(table)) {
      addColumnReads(reads, node, parser);
    }
    return reads;
  }
  const inherited = base.columnReads;
  if (entry.where.length === 0 && entry.params.size === 0 && entry.scalars.size === 0) {
    return inherited;
  }
  const reads = new Set(inherited);
  for (const node of entry.where) {
    addColumnReads(reads, node, parser);
  }
  for (const definition of entry.params.values()) {
    addColumnReads(reads, scalarNode(definition), parser);
  }
  for (const definition of entry.scalars.values()) {
    addColumnReads(reads, scalarNode(definition), parser);
  }
  return reads;
}

/** Adds the column names `node` reads in `parser` to `reads`. */
function addColumnReads(reads: Set<string>, node: QueryExpressionNode, parser: QueryParser): void {
  for (const name of nodeColumnReads(node, parser)) {
    reads.add(name);
  }
}

/** The column names `node` reads in `parser`; see {@link chainColumnReads}. */
function nodeColumnReads(node: QueryExpressionNode, parser: QueryParser): ReadonlySet<string> {
  return referencedNames(
    levelReferences(node.parse(parser.context), parser.context),
    parser.context,
    COLUMN_READS,
  ).names;
}

/** The nodes of `table`'s chain: its predicates, scalars, and series fields. */
function* chainNodes(table: ViewRelationNode): Iterable<QueryExpressionNode> {
  yield* table.where;
  for (const definition of table.scalars.values()) {
    yield scalarNode(definition);
  }
  if (table.timestamp !== undefined) {
    yield table.timestamp;
  }
  const { timeseries } = table;
  if (timeseries !== undefined) {
    yield* timeseries.identity ?? [];
    if (timeseries.accumulationStart !== undefined) {
      yield timeseries.accumulationStart;
    }
    yield* timeseries.descriptive ?? [];
  }
}
