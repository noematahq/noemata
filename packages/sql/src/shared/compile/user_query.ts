import { groupByElements } from '../group_by_elements.ts';
import type {
  QueryExpressionNode,
  QueryNode,
  QueryRelationNode,
  QuerySelectNode,
} from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import type { QueryParser } from '../query_parser.ts';
import {
  levelReferences,
  levelReferencesOutsideFrom,
  nestedNames,
  referencedNames,
  type ReferencedNames,
  type ReferenceReader,
} from './references.ts';

/**
 * The user query as a select node, when it reads as one: the node itself,
 * which may be an invocation that stands for the select.
 */
export function userSelect(query: QueryNode): QuerySelectNode | undefined {
  // An invocation of a select stands for it in every position that admits a select.
  return NodeRead.of(query).is('select') ? (query as QuerySelectNode) : undefined;
}

/** {@link userSelect} of a query read in an environment. */
export function userSelectRead(query: NodeRead): NodeRead<QuerySelectNode> | undefined {
  return query.is('select') ? query : undefined;
}

/**
 * The top-level output aliases (`expr AS Name`) of a select: the names that
 * would shadow a view scalar bound at the same level.
 */
export function outputAliases(select: QuerySelectNode | NodeRead<QuerySelectNode>): Set<string> {
  const aliases = new Set<string>();
  for (const item of NodeRead.from(select).list('items')) {
    if (item.is('aliased_select_item')) {
      aliases.add(item.field('alias').node.body);
    }
  }
  return aliases;
}

/**
 * The expression each output alias names, by alias, read in its
 * environment; the first item wins for a repeated alias. `wrapped()` of a
 * read is the expression as one that reads the same in any other position.
 */
export function selectAliases(
  select: QuerySelectNode | NodeRead<QuerySelectNode>,
): ReadonlyMap<string, NodeRead<QueryExpressionNode>> {
  const aliases = new Map<string, NodeRead<QueryExpressionNode>>();
  for (const item of NodeRead.from(select).list('items')) {
    if (!item.is('aliased_select_item')) {
      continue;
    }
    const alias = item.field('alias').node.body;
    const selected = item.field('item');
    if (!aliases.has(alias) && selected.is('select_item')) {
      aliases.set(alias, selected.field('expression'));
    }
  }
  return aliases;
}

/** Returns whether a select uses grouping or `DISTINCT` to combine rows. */
export function foldsRows(select: QuerySelectNode | NodeRead<QuerySelectNode>): boolean {
  const read = NodeRead.from(select);
  const { quantifier } = read.node.body;
  return groupByElements(read).length > 0 || (quantifier !== undefined && 'distinct' in quantifier);
}

/**
 * The name a plain relation reads: an identifier's (joined) path. A `raw`
 * relation is text the dialect could not read as a name, and a nested query
 * or a join names nothing.
 */
function relationName(relation: QueryRelationNode): string | undefined {
  if (relation.kind === 'identifier') {
    const { body: identifier } = relation;
    return Array.isArray(identifier) ? identifier.join('.') : identifier;
  }
  return undefined;
}

/** Returns the view table named by a select's bare `FROM`, when it names one table. */
export function soleFromTable(
  select: QuerySelectNode | NodeRead<QuerySelectNode>,
  tableNames: ReadonlySet<string>,
): string | undefined {
  const read = NodeRead.from(select);
  const from = read.optional('from');
  if (
    read.node.body.with !== undefined ||
    from === undefined ||
    from.kind === 'join' ||
    from.kind === 'aliased_relation'
  ) {
    return undefined;
  }
  const name = relationName(from.node);
  return name !== undefined && tableNames.has(name) ? name : undefined;
}

/** Whether a name walk enters nested compile levels or stops at them. */
export type NestedLevels = 'skip' | 'enter';

/** The names a query node references. */
export interface NameReferences {
  /** Each identifier's joined path, each `*` qualifier, and the names in SQL text the dialect only tokenizes. */
  names: ReadonlySet<string>;
  /** The first part of each qualified identifier and `*` qualifier. */
  qualifiers: ReadonlySet<string>;
}

/** Reader configurations for joined names, excluding or including nested levels. */
const JOINED: Record<NestedLevels, ReferenceReader> = {
  skip: { levels: 'contextless', values: 'joined', relations: 'joined' },
  enter: { levels: 'all', values: 'joined', relations: 'joined' },
};

/** The names `node`, or a read in its environment, references for `reader`. */
export function readNames(
  node: QueryNode | NodeRead,
  parser: QueryParser,
  reader: ReferenceReader,
): ReferencedNames {
  const read = NodeRead.from(node);
  return referencedNames(
    levelReferences(read.node, parser.context, read.environment),
    parser.context,
    reader,
  );
}

/**
 * Whether a select's own level references `name` outside its `FROM`
 * relation and nested compile levels, or contains unreadable text.
 */
export function referencesNameOutsideFrom(
  select: NodeRead<QuerySelectNode>,
  name: string,
  parser: QueryParser,
): boolean {
  const referenced = referencedNames(
    levelReferencesOutsideFrom(select.node, parser.context, select.environment),
    parser.context,
    JOINED.skip,
  );
  return referenced.opaque || referenced.names.has(name);
}

/**
 * Returns the names `node` references, inside nested compile levels when
 * `levels` is `'enter'`, or `undefined` when the walk reaches text the dialect
 * cannot read.
 */
export function nameReferences(
  node: QueryNode | NodeRead,
  parser: QueryParser,
  levels: NestedLevels,
): NameReferences | undefined {
  const referenced = readNames(node, parser, JOINED[levels]);
  return referenced.opaque ? undefined : referenced;
}

/** {@link nameReferences} of `node` for each of its {@link NestedLevels}, from one walk of each level. */
export type NameReferencesByLevels = Record<NestedLevels, NameReferences | undefined>;

/** {@link nameReferences} with `'skip'` and with `'enter'`, from one walk of each level. */
export function nameReferencesByLevels(
  node: QueryNode | NodeRead,
  parser: QueryParser,
): NameReferencesByLevels {
  const read = NodeRead.from(node);
  const { contextless, all } = nestedNames(
    levelReferences(read.node, parser.context, read.environment),
    parser.context,
    'joined',
  );
  return {
    skip: contextless.opaque ? undefined : contextless,
    enter: all.opaque ? undefined : all,
  };
}
