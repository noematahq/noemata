import { groupByElements, groupingExpressions } from '../group_by_elements.ts';
import { NodeRead } from '../node_read.ts';
import type { NodeContext } from '../node_context.ts';
import { ALL_NODE_KINDS, NodeKinds } from '../node_kinds.ts';
import type { QueryDialect } from '../query_dialect.ts';
import {
  isQueryExpressionNode,
  q,
  type QueryExpressionNode,
  type QueryNode,
  type QuerySelectNode,
  type QuerySyntaxNode,
} from '../query_node.ts';
import { mapNodes, type QueryChildMap } from '../query_node_base.ts';
import { structuralKeyIn } from '../structural_key_in.ts';
import { mapChildrenIn, rewriteRead } from '../template_rewrite.ts';
import type { ReplacedExpressions } from './level_demand.ts';
import type { LevelTableRead } from './level_table_read.ts';
import { UnmappedInlineAggregateError } from './level_table_replacement_errors.ts';
import { withEntryNamesIn } from './levels.ts';
import { conjunctsOf } from './narrowing.ts';
import { ScalarExpressions, type ScalarExpression } from './scalar_expressions.ts';
import { selectAliases } from './user_query.ts';
import type { ViewTableSpec } from './view_spec.ts';

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The spec a level reads its sole view table as, which `CompileOptions.levelTable`
 * returns, and the expressions of the level the compile replaces before it
 * reads the spec: inline aggregates and row expressions read by the names of
 * scalars of the spec, and `WHERE` conjuncts that every row of the spec satisfies.
 */
export class LevelTableReplacement implements ReplacedExpressions {
  /** The empty map of structural keys to names. */
  static readonly NO_NAMES = NO_NAMES;
  /** The empty set of structural keys. */
  static readonly NO_KEYS = NO_KEYS;

  readonly spec: ViewTableSpec;
  /**
   * The name of an aggregate scalar of {@link spec} for the structural key of
   * each inline aggregate of the level's demand (see `LevelDemand.inline`).
   */
  readonly inline: ReadonlyMap<string, string>;
  /**
   * The name of a row scalar of {@link spec} for the structural key of each
   * row expression of the level that the level reads by that name, outside
   * aggregate calls.
   */
  readonly rows: ReadonlyMap<string, string>;
  /** The structural keys of the `WHERE` conjuncts that every row of {@link spec} satisfies. */
  readonly satisfied: ReadonlySet<string>;
  /**
   * The row expressions that the level reads as row scalars of {@link spec}
   * wherever it writes them, inside the arguments of aggregate calls as well
   * (see {@link withReplacedExpressions}).
   */
  readonly expressions: ScalarExpressions;
  /** See {@link read}. */
  #read: ReadonlySet<string> = NO_KEYS;

  constructor(
    spec: ViewTableSpec,
    inline: ReadonlyMap<string, string>,
    rows: ReadonlyMap<string, string>,
    satisfied: ReadonlySet<string>,
    expressions: ScalarExpressions,
  ) {
    this.spec = spec;
    this.inline = inline;
    this.rows = rows;
    this.satisfied = satisfied;
    this.expressions = expressions;
  }

  /** The replacement by `spec` of a level whose expressions stay as they are. */
  static of(spec: ViewTableSpec): LevelTableReplacement {
    return new LevelTableReplacement(spec, NO_NAMES, NO_NAMES, NO_KEYS, ScalarExpressions.NONE);
  }

  /**
   * The names of the row scalars of {@link expressions} that the rewrite of
   * the level wrote in place of its expressions; empty before
   * {@link withReplacedExpressions} rewrites the level.
   */
  get read(): ReadonlySet<string> {
    return this.#read;
  }

  /** Records {@link read}; called by {@link withReplacedExpressions}. */
  recordRead(names: ReadonlySet<string>): void {
    this.#read = names;
  }
}

/**
 * The level `query` of `read`, a select, with the expressions `replacement`
 * names replaced in its own clauses:
 *
 * - each aggregate call in the select items, `HAVING` and `ORDER BY` whose
 *   structural key `replacement.inline` holds, by an identifier of the
 *   mapped name;
 * - each expression outside aggregate calls in the select items, `WHERE`,
 *   `GROUP BY`, `HAVING` and `ORDER BY` whose structural key
 *   `replacement.rows` holds, by an identifier of the mapped name;
 * - each expression in the same clauses, inside the arguments of aggregate
 *   calls as well, whose structural key `replacement.expressions` holds, by
 *   an identifier of the mapped name (see below);
 * - each `WHERE` conjunct whose structural key `replacement.satisfied` holds,
 *   by nothing, and the `WHERE` by nothing when no conjunct is left.
 *
 * Aliases stay, so a select item without an alias that reads a replaced
 * expression changes its output column name (see `LevelDemand.unaliased`).
 * Subqueries and nested levels keep their expressions. Throws
 * {@link UnmappedInlineAggregateError} when `replacement.inline` is not empty
 * and the demand of `read` reports an inline aggregate that it does not hold.
 * Returns `query` when the four collections are empty or no expression changes.
 *
 * The keys of `replacement.expressions` are the keys of expressions in the
 * name space of the table: each name reads a scalar or a physical column of
 * the table. An expression of the level has that meaning, and is replaced,
 * when none of its references and not the mapped name is an output alias of
 * the level, a name the level's `WITH` binds, or a binding above the table
 * (`ViewSpec.scalars` and `ViewSpec.hidden`). The outermost match wins, a
 * bare name is never replaced, and a name qualified by the table alias is
 * another structural key, so it is not replaced. Text the dialect does not
 * parse, which includes every lambda, stays whole. An expression of the
 * collection is replaced in no clause when the level also reads it where the
 * rewrite keeps it: in a select item without an alias, whose output column
 * name would change, in a `WITH` entry or named window, or in text that names
 * one of its references. The exclusion also applies to subexpressions held by
 * that expression, so nested expressions stay unchanged across clauses.
 *
 * In a level with `GROUP BY`, select items, `GROUP BY`, `HAVING` and `ORDER BY`
 * replace expressions outside aggregate calls only when the expression is a
 * group key or contains one. The rewrite descends into other expressions and
 * replaces matching group keys and expressions inside them. `WHERE` and
 * aggregate arguments replace every match.
 */
export function withReplacedExpressions(
  query: QueryNode,
  read: LevelTableRead,
  replacement: LevelTableReplacement,
  dialect: QueryDialect,
): QueryNode {
  const { inline, rows, satisfied, expressions } = replacement;
  if (inline.size === 0 && rows.size === 0 && satisfied.size === 0 && expressions.size === 0) {
    return query;
  }
  if (inline.size > 0) {
    const demanded = read.demand();
    if ('demand' in demanded) {
      for (const key of demanded.demand.inline.keys()) {
        if (!inline.has(key)) {
          throw new UnmappedInlineAggregateError(read.alias, key);
        }
      }
    }
  }
  const level = NodeRead.of(query as QuerySelectNode);
  if (
    inline.size === 0 &&
    rows.size === 0 &&
    satisfied.size === 0 &&
    !levelHoldsExpression(level, expressions)
  ) {
    return query;
  }
  const groupKeys = expressions.size > 0 ? groupKeysOf(level) : undefined;
  let rewrite = new LevelExpressionRewrite(replacement, NO_KEYS, read, dialect, level, groupKeys);
  let next = rewrite.level(query, satisfied);
  // Each pass excludes at least one more key, so the passes end within `expressions.size` reruns.
  for (
    let excluded = rewrite.excludedAgain();
    excluded.size > 0;
    excluded = rewrite.excludedAgain()
  ) {
    rewrite = new LevelExpressionRewrite(replacement, excluded, read, dialect, level, groupKeys);
    next = rewrite.level(query, satisfied);
  }
  if (expressions.size > 0) {
    replacement.recordRead(rewrite.written);
  }
  return next;
}

/**
 * Whether a clause of `level` that the rewrite replaces expressions in holds
 * an expression of `expressions` outside subqueries and unparsed text. The
 * walk reads the clauses without building nodes, so a level without a match
 * costs no rewrite.
 */
function levelHoldsExpression(
  level: NodeRead<QuerySelectNode>,
  expressions: ScalarExpressions,
): boolean {
  const { body } = level.node;
  const { environment } = level;
  for (const clause of [body.items, body.where, body.group_by, body.having, body.order_by]) {
    if (clause === undefined) {
      continue;
    }
    const nodes = Array.isArray(clause) ? (clause as readonly QueryNode[]) : [clause as QueryNode];
    for (const node of nodes) {
      if (environment.some(node, holdsExpression, expressions)) {
        return true;
      }
    }
  }
  return false;
}

/** Whether `node`, read in `environment`, or a node below it holds an expression of `expressions`. */
function holdsExpression(
  node: QueryNode,
  environment: NodeContext,
  expressions: ScalarExpressions,
): boolean {
  const { kind } = node;
  if (kind === 'select' || kind === 'set_operation' || kind === 'values' || kind === 'syntax') {
    return false;
  }
  if (
    (kind === 'native' || expressions.kinds.has(kind)) &&
    isQueryExpressionNode(node) &&
    expressions.byKey.has(structuralKeyIn(node, environment))
  ) {
    return true;
  }
  return environment.someChild(node, holdsExpression, expressions);
}

/**
 * The structural keys of `GROUP BY` expressions, including expressions named
 * through grouping sets, rollups, cubes, select aliases, or positive select
 * positions. Returns `undefined` when `level` has no `GROUP BY`.
 */
function groupKeysOf(level: NodeRead<QuerySelectNode>): ReadonlySet<string> | undefined {
  const elements = groupByElements(level);
  if (elements.length === 0) {
    return undefined;
  }
  const aliases = selectAliases(level);
  const keys = new Set<string>();
  for (const element of groupingExpressions(elements)) {
    const named = groupKeyNamedBy(element, level, aliases) ?? element;
    keys.add(named.structuralKey);
    keys.add(named.view().structuralKey);
  }
  return keys;
}

/**
 * The expression named by a grouping element's select alias or position.
 * Returns `undefined` for an out-of-range position or a position naming `*`.
 */
function groupKeyNamedBy(
  element: NodeRead<QueryExpressionNode>,
  level: NodeRead<QuerySelectNode>,
  aliases: ReadonlyMap<string, NodeRead<QueryExpressionNode>>,
): NodeRead | undefined {
  const view = element.view();
  if (view.is('identifier')) {
    const { body } = view.node;
    return typeof body === 'string' ? aliases.get(body) : undefined;
  }
  if (!view.is('literal') || !('number' in view.node.body)) {
    return undefined;
  }
  const position = Number(view.node.body.number.text);
  const items = level.list('items');
  if (!Number.isInteger(position) || position < 1 || position > items.length) {
    return undefined;
  }
  const item = items[position - 1]!;
  if (item.is('select_item')) {
    return item.field('expression');
  }
  if (item.is('aliased_select_item')) {
    const selected = item.field('item');
    return selected.is('select_item') ? selected.field('expression') : undefined;
  }
  return undefined;
}

/** The node kinds a rewrite of inline aggregates alone enters: those that may hold an aggregate call. */
const CALL_KINDS = NodeKinds.aggregate | NodeKinds.functionCall | NodeKinds.native;

/** One rewrite of a level's clauses by {@link withReplacedExpressions}. */
class LevelExpressionRewrite {
  readonly #inline: ReadonlyMap<string, string>;
  readonly #rows: ReadonlyMap<string, string>;
  readonly #expressions: ScalarExpressions;
  /** The keys of {@link #expressions} the rewrite does not replace. */
  readonly #excluded: ReadonlySet<string>;
  readonly #read: LevelTableRead;
  readonly #dialect: QueryDialect;
  readonly #level: NodeRead<QuerySelectNode>;
  /** The environment the level's clauses read their slots in. */
  readonly environment: NodeContext;
  /** The node kinds the rewrite enters: every kind when it replaces row expressions. */
  readonly kinds: number;
  /** The keys of {@link #expressions} the rewrite replaced. */
  readonly #replaced = new Set<string>();
  /** The names of the scalars the rewrite wrote for {@link #expressions}. */
  readonly written = new Set<string>();
  /** The keys of {@link #expressions} the level reads where the rewrite keeps them. */
  readonly #kept = new Set<string>();
  /**
   * The structural keys of the level's group keys, or `undefined` when the
   * level has no `GROUP BY` or the rewrite replaces no expression of
   * {@link #expressions}.
   */
  readonly #groupKeys: ReadonlySet<string> | undefined;
  /** The aggregate calls whose arguments the rewrite is in. */
  #inAggregate = 0;
  /** The group keys the rewrite is in. */
  #inGroupKey = 0;
  /** Whether the rewrite is in a clause that reads the level's groups: items, `GROUP BY`, `HAVING` or `ORDER BY`. */
  #inGroupedClause = false;
  /** Whether the rewrite records matches of {@link #expressions} as kept, without replacing them. */
  #keeping = false;
  /** The names that do not read the table in the level; built on the first match. */
  #shadowing: ShadowingNames | undefined;

  constructor(
    replacement: LevelTableReplacement,
    excluded: ReadonlySet<string>,
    read: LevelTableRead,
    dialect: QueryDialect,
    level: NodeRead<QuerySelectNode>,
    groupKeys: ReadonlySet<string> | undefined,
  ) {
    this.#groupKeys = groupKeys;
    this.#inline = replacement.inline;
    this.#rows = replacement.rows;
    this.#expressions = replacement.expressions;
    this.#excluded = excluded;
    this.#read = read;
    this.#dialect = dialect;
    this.#level = level;
    this.environment = level.environment;
    this.kinds =
      replacement.rows.size > 0 || replacement.expressions.size > 0 ? ALL_NODE_KINDS : CALL_KINDS;
  }

  /** The level `query` with its clauses rewritten, or `query` when nothing changes. */
  level(query: QueryNode, satisfied: ReadonlySet<string>): QueryNode {
    const level = this.#level;
    const { body } = level.node;
    const readsRows = this.#rows.size > 0 || this.#expressions.size > 0;
    if (this.#expressions.size > 0) {
      this.#keepIn(body.with?.entries);
      this.#keepIn(body.named_windows);
    }
    this.#inGroupedClause = true;
    const items = mapNodes(
      body.items,
      this.#expressions.size > 0 ? replaceItem : replaceChild,
      this,
    ) as QuerySelectNode['body']['items'];
    this.#inGroupedClause = false;
    const where = this.where(level, satisfied);
    this.#inGroupedClause = true;
    const groupBy = readsRows
      ? (mapNodes(body.group_by, replaceChild, this) as QuerySelectNode['body']['group_by'])
      : body.group_by;
    const having = mapNodes(body.having, replaceChild, this) as QuerySelectNode['body']['having'];
    const orderBy = mapNodes(
      body.order_by,
      replaceChild,
      this,
    ) as QuerySelectNode['body']['order_by'];
    this.#inGroupedClause = false;
    if (
      items === body.items &&
      where === body.where &&
      groupBy === body.group_by &&
      having === body.having &&
      orderBy === body.order_by
    ) {
      return query;
    }
    // The other clauses hold the prepared body's nodes, which read their slots in this environment.
    const next: QuerySelectNode['body'] = { ...body, items };
    if (where === undefined) {
      delete next.where;
    } else {
      next.where = where;
    }
    if (groupBy !== undefined) {
      next.group_by = groupBy;
    }
    if (having !== undefined) {
      next.having = having;
    }
    if (orderBy !== undefined) {
      next.order_by = orderBy;
    }
    return level.environment.wrap(q.uncached.select(next));
  }

  /**
   * The keys the next rewrite excludes: those of this one, and the keys of
   * {@link #expressions} it replaced that the level also reads where they
   * are kept; empty when it replaced no such key.
   */
  excludedAgain(): ReadonlySet<string> {
    if (this.#kept.size === 0 || this.#replaced.size === 0) {
      return NO_KEYS;
    }
    const kept = new Set<string>();
    for (const key of this.#replaced) {
      if (this.#kept.has(key)) {
        kept.add(key);
      }
    }
    return kept.size === 0 ? NO_KEYS : new Set([...this.#excluded, ...kept]);
  }

  /**
   * The `WHERE` of `level` rewritten, without the conjuncts whose structural
   * keys `satisfied` holds: the clause node itself when nothing changes, and
   * `undefined` when no conjunct is left.
   */
  where(
    level: NodeRead<QuerySelectNode>,
    satisfied: ReadonlySet<string>,
  ): QuerySelectNode['body']['where'] {
    const { where } = level.node.body;
    const read = where === undefined ? undefined : level.optional('where');
    if (read === undefined) {
      return where;
    }
    if (satisfied.size > 0) {
      const conjuncts = conjunctsOf(read);
      const kept = conjuncts.filter((conjunct) => !satisfied.has(conjunct.structuralKey));
      if (kept.length < conjuncts.length) {
        let combined: QueryExpressionNode | undefined;
        for (const conjunct of kept) {
          const next = this.#conjunct(conjunct);
          combined = combined === undefined ? next : q.uncached.binary(combined, { and: {} }, next);
        }
        return combined;
      }
    }
    return this.#rows.size > 0 || this.#expressions.size > 0
      ? (rewriteRead(where!, this.environment, this.rewrite, this.kinds) as QueryExpressionNode)
      : where;
  }

  /** The conjunct `read` rewritten, as a node that reads the same in the level's environment. */
  #conjunct(read: NodeRead<QueryExpressionNode>): QueryExpressionNode {
    const next = rewriteRead(read.node, read.environment, this.rewrite, this.kinds);
    return (
      read.environment === this.environment ? next : read.environment.wrap(next as QueryNode)
    ) as QueryExpressionNode;
  }

  /** Records the matches of {@link #expressions} in the nodes of `list` as kept. */
  #keepIn(list: readonly QueryNode[] | undefined): void {
    if (list === undefined) {
      return;
    }
    this.#keeping = true;
    for (const { node, environment } of this.environment.readList(list)) {
      rewriteRead(node, environment, this.rewrite, this.kinds);
    }
    this.#keeping = false;
  }

  /** A select item rewritten; an item without an alias keeps the matches of {@link #expressions}. */
  readonly item = (node: QueryNode, environment: NodeContext): QueryNode => {
    if (node.kind === 'aliased_select_item' || node.kind === 'select_star') {
      return this.rewrite(node, environment);
    }
    this.#keeping = true;
    const next = this.rewrite(node, environment);
    this.#keeping = false;
    return next;
  };

  /** `node`, read in `environment`, with each mapped expression replaced by its name. */
  readonly rewrite = (node: QueryNode, environment: NodeContext): QueryNode => {
    const { kind } = node;
    if (kind === 'select' || kind === 'set_operation' || kind === 'values') {
      return node;
    }
    const expressions = this.#expressions;
    if (kind === 'syntax') {
      if (expressions.size > 0) {
        this.#keepText(node as QuerySyntaxNode);
      }
      return node;
    }
    const rows = this.#inAggregate === 0 && this.#rows.size > 0;
    const matches =
      expressions.size > 0 &&
      kind !== 'identifier' &&
      (kind === 'native' || expressions.kinds.has(kind));
    const groupKeys =
      this.#inGroupedClause && this.#inAggregate === 0 && this.#inGroupKey === 0
        ? this.#groupKeys
        : undefined;
    if ((rows || matches || groupKeys !== undefined) && isQueryExpressionNode(node)) {
      const key = structuralKeyIn(node, environment);
      const name = rows ? this.#rows.get(key) : undefined;
      if (name !== undefined) {
        return q.uncached.ident(name);
      }
      const groupKey = groupKeys !== undefined && groupKeys.has(key);
      const expression =
        matches && (groupKeys === undefined || groupKey) ? expressions.byKey.get(key) : undefined;
      if (expression !== undefined && this.#reads(key, expression)) {
        if (this.#keeping) {
          this.#kept.add(key);
        } else {
          this.#replaced.add(key);
          this.written.add(expression.name);
          return q.uncached.ident(expression.name);
        }
      }
      if (groupKey) {
        this.#inGroupKey++;
        const next = this.#children(node, environment);
        this.#inGroupKey--;
        return next;
      }
    }
    return this.#children(node, environment);
  };

  /** `node`, read in `environment`, with its children rewritten; an aggregate call by its inline name. */
  #children(node: QueryNode, environment: NodeContext): QueryNode {
    if (this.#isAggregateCall(node, environment)) {
      // An aggregate call's arguments keep the row expressions: the call is replaced by its own key.
      const name = this.#inline.get(this.#callKey(node, environment));
      if (name !== undefined) {
        return q.uncached.ident(name);
      }
      if (this.#expressions.size === 0) {
        return node;
      }
      this.#inAggregate++;
      const next = mapChildrenIn(node, environment, this.rewrite, this.kinds);
      this.#inAggregate--;
      return next;
    }
    return mapChildrenIn(node, environment, this.rewrite, this.kinds);
  }

  /** Whether the level reads the expression of `key` as the table's: see {@link withReplacedExpressions}. */
  #reads(key: string, expression: ScalarExpression): boolean {
    if (this.#excluded.has(key)) {
      return false;
    }
    const shadowing = (this.#shadowing ??= new ShadowingNames(this.#level, this.#read));
    if (shadowing.has(expression.name)) {
      return false;
    }
    for (const name of expression.references) {
      if (shadowing.has(name)) {
        return false;
      }
    }
    return true;
  }

  /** Records each expression whose references `text` may name as kept: every one when its names are unknown. */
  #keepText(text: QuerySyntaxNode): void {
    const names = this.#dialect.textFacts(text)?.names;
    for (const [key, expression] of this.#expressions.byKey) {
      if (names === undefined || [...expression.references].some((name) => names.has(name))) {
        this.#kept.add(key);
      }
    }
  }

  /** The structural key of the aggregate call `node`, or of the call a native node spells. */
  #callKey(node: QueryNode, environment: NodeContext): string {
    return node.kind === 'native'
      ? NodeRead.of(node, environment).view().structuralKey
      : structuralKeyIn(node, environment);
  }

  /** Whether `node` is an aggregate call, or a native spelling of one. */
  #isAggregateCall(node: QueryNode, environment: NodeContext): boolean {
    if (node.kind === 'native') {
      return this.#isAggregateCall(NodeRead.of(node, environment).view().node, environment);
    }
    if (node.kind === 'aggregate_call') {
      return true;
    }
    if (node.kind !== 'function_call') {
      return false;
    }
    const { name } = (node as Extract<QueryNode, { kind: 'function_call' }>).body;
    return this.#dialect.isAggregateFunction(
      typeof name === 'string' ? name : name[name.length - 1]!,
    );
  }
}

/**
 * The names of a level that read no name of its table: the output aliases,
 * the names the level's `WITH` binds, and the bindings above the table.
 */
class ShadowingNames {
  readonly #aliases: ReadonlyMap<string, unknown>;
  readonly #with: ReadonlySet<string>;
  readonly #read: LevelTableRead;

  constructor(level: NodeRead<QuerySelectNode>, read: LevelTableRead) {
    this.#aliases = selectAliases(level);
    this.#with = new Set(withEntryNamesIn(level.node.body.with, level.environment));
    this.#read = read;
  }

  has(name: string): boolean {
    const { spec } = this.#read;
    return (
      this.#aliases.has(name) ||
      this.#with.has(name) ||
      spec.scalars.has(name) ||
      spec.hidden.has(name)
    );
  }
}

const replaceChild: QueryChildMap<LevelExpressionRewrite> = (child, rewrite) =>
  // A list for a list slot is spliced into the list around it by `mapNodes`.
  rewriteRead(child as QueryNode, rewrite.environment, rewrite.rewrite, rewrite.kinds) as QueryNode;

const replaceItem: QueryChildMap<LevelExpressionRewrite> = (child, rewrite) =>
  rewriteRead(child as QueryNode, rewrite.environment, rewrite.item, rewrite.kinds) as QueryNode;
