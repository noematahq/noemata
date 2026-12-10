import { NodeRead } from '../node_read.ts';
import type { QueryDialect } from '../query_dialect.ts';
import {
  isQueryExpressionNode,
  QueryMeasureNode,
  type QueryExpressionNode,
  type QueryIdentifierNode,
  type QueryNode,
  type QuerySelectNode,
  type QuerySyntaxNode,
} from '../query_node.ts';
import { groupByElements } from '../group_by_elements.ts';
import { isOrderByAllExpression } from '../order_by_all.ts';
import { readExpressions, readExpressionsIn } from './expression_reads.ts';
import type { IdentifierPath } from './references.ts';
import { conjunctsOf } from './narrowing.ts';
import { foldsRows, selectAliases, userSelectRead } from './user_query.ts';
import type { ViewSpec, ViewTableSpec } from './view_spec.ts';

/** Why a name cannot describe what a level reads from its sole table. */
export type LevelDemandRefusalCode =
  /** The level is a set operation or `VALUES`. */
  | 'set_operation'
  /** The level's `FROM` is not the sole table alone: a join, a second relation, or a `WITH`. */
  | 'relation'
  /**
   * The level calls an aggregate function where the demand cannot report it,
   * or reads a binding that calls one (see {@link InlineAggregate}).
   */
  | 'inline_aggregate'
  /** The level evaluates a window function or declares a named window. */
  | 'window'
  /** The level holds text the dialect cannot read, or a binding whose references cannot be read. */
  | 'unreadable'
  /** The level selects columns by `*` or by pattern. */
  | 'dynamic_columns'
  /** An expression of the level holds a subquery or names a relation in an argument. */
  | 'subquery'
  /** The level names a column qualified by a name other than the table's alias. */
  | 'qualified_name';

/** The refusal of a level demand, with the expression that refuses it. */
export class LevelDemandRefusal {
  readonly code: LevelDemandRefusalCode;
  /** The expression, clause or binding that refuses the demand. */
  readonly subject: NodeRead | string;
  readonly #what: string;
  readonly #dialect: QueryDialect;

  constructor(
    code: LevelDemandRefusalCode,
    subject: NodeRead | string,
    what: string,
    dialect: QueryDialect,
  ) {
    this.code = code;
    this.subject = subject;
    this.#what = what;
    this.#dialect = dialect;
  }

  /** A sentence that names the refusing expression and says what it does, rendered on read. */
  get reason(): string {
    const { subject } = this;
    const named =
      typeof subject === 'string' ? subject : this.#dialect.render(subject.wrapped()).sql;
    return `\`${named}\` ${this.#what}.`;
  }

  /** The refusal of a demand by the aggregate call `call`. */
  static ofAggregateCall(call: NodeRead, dialect: QueryDialect): LevelDemandRefusal {
    return new LevelDemandRefusal('inline_aggregate', call, CALLS_AGGREGATE, dialect);
  }
}

/** What {@link LevelDemandRefusal} says of an aggregate call that refuses a demand. */
const CALLS_AGGREGATE = 'calls an aggregate function';

/** An expression of a level clause with the names of the sole table it reads. */
export class DemandedExpression {
  /** The expression, read in the level's environment. */
  readonly read: NodeRead;
  /** The row scalars and physical columns the expression reads outside aggregates. */
  readonly rows: ReadonlySet<string>;
  /** The aggregate scalars of the table the expression reads. */
  readonly aggregates: ReadonlySet<string>;
  /** The structural keys of the {@link InlineAggregate}s the expression reads. */
  readonly inline: ReadonlySet<string>;

  constructor(
    read: NodeRead,
    rows: ReadonlySet<string>,
    aggregates: ReadonlySet<string>,
    inline: ReadonlySet<string>,
  ) {
    this.read = read;
    this.rows = rows;
    this.aggregates = aggregates;
    this.inline = inline;
  }
}

/**
 * An aggregate call that a level writes itself, such as `countIf(IsError)`,
 * with the names its arguments read from the table.
 */
export class InlineAggregate {
  /** The call, read in the level's environment: an `aggregate_call` or an aggregate `function_call`. */
  readonly call: NodeRead<QueryExpressionNode>;
  /** The structural key of {@link call}. */
  readonly key: string;
  /**
   * The row scalars and physical columns that the call's arguments,
   * parameters and filter read. A binding above the table reads as the names
   * its body reads.
   */
  readonly rows: ReadonlySet<string>;
  /** The names bound above the table that the call's arguments, parameters and filter read. */
  readonly bindings: ReadonlySet<string>;

  constructor(
    call: NodeRead<QueryExpressionNode>,
    key: string,
    rows: ReadonlySet<string>,
    bindings: ReadonlySet<string>,
  ) {
    this.call = call;
    this.key = key;
    this.rows = rows;
    this.bindings = bindings;
  }
}

/**
 * What a level reads from its sole table, by name, without the bodies of the
 * table's scalars and aggregates. A name bound above the table is followed
 * through the references of its body.
 */
export class LevelDemand {
  /**
   * The row scalars and physical columns of the table the level reads
   * outside aggregate scalars and inline aggregates, in every clause.
   */
  readonly rows: ReadonlySet<string>;
  /** The table's aggregate scalars the level reads, in every clause. */
  readonly aggregates: ReadonlySet<string>;
  /**
   * The distinct aggregate calls that the select items, `HAVING` and
   * `ORDER BY` write themselves, by structural key, in walk order.
   */
  readonly inline: ReadonlyMap<string, InlineAggregate>;
  /** The names bound above the table that the level reads, directly or through other bindings. */
  readonly bindings: ReadonlySet<string>;
  /** The `GROUP BY` elements, each with the names it reads; an output alias reads as its item. */
  readonly grouping: readonly DemandedExpression[];
  /** The conjuncts of the `WHERE`, each with the names it reads. */
  readonly filters: readonly DemandedExpression[];
  /** The rows the select items, `HAVING` and `ORDER BY` read outside inline aggregates. */
  readonly other: ReadonlySet<string>;
  /**
   * The first inline aggregate call, or replaced row expression, that a
   * select item without an alias reads, whose output column the database
   * names after the item's text; `null` when no such item reads one.
   */
  readonly unaliased: NodeRead<QueryExpressionNode> | null;
  /**
   * Whether the level groups or selects `DISTINCT` rows (see `foldsRows`). A
   * level that reads rows and neither folds nor reads an aggregate returns one
   * row per table row.
   */
  readonly foldsRows: boolean;

  constructor(parts: {
    rows: ReadonlySet<string>;
    aggregates: ReadonlySet<string>;
    inline: ReadonlyMap<string, InlineAggregate>;
    bindings: ReadonlySet<string>;
    grouping: readonly DemandedExpression[];
    filters: readonly DemandedExpression[];
    other: ReadonlySet<string>;
    unaliased: NodeRead<QueryExpressionNode> | null;
    foldsRows: boolean;
  }) {
    this.rows = parts.rows;
    this.aggregates = parts.aggregates;
    this.inline = parts.inline;
    this.bindings = parts.bindings;
    this.grouping = parts.grouping;
    this.filters = parts.filters;
    this.other = parts.other;
    this.unaliased = parts.unaliased;
    this.foldsRows = parts.foldsRows;
  }

  /** Whether the level reads `name` as a row, an aggregate scalar or a binding. */
  reads(name: string): boolean {
    return this.rows.has(name) || this.aggregates.has(name) || this.bindings.has(name);
  }

  /** Whether a `GROUP BY` element reads the row `name`, such as a time bucket scalar. */
  groupsBy(name: string): boolean {
    return this.grouping.some((element) => element.rows.has(name));
  }
}

/**
 * The row expressions a level reads by name and the `WHERE` conjuncts it
 * drops, by structural key, which a demand walk reads the level under.
 */
export interface ReplacedExpressions {
  /** The name of a row scalar that the level reads in place of each row expression. */
  readonly rows: ReadonlyMap<string, string>;
  /** The `WHERE` conjuncts that every row of the table read satisfies. */
  readonly satisfied: ReadonlySet<string>;
}

/** A level demand, or the refusal of the first expression that a name cannot describe. */
export type LevelDemandResult = { demand: LevelDemand } | { refusal: LevelDemandRefusal };

/**
 * What `level` reads from its sole table `alias`, whose aggregate scalars are
 * those of `table`, under the bindings of `spec`. The walk reads the level's
 * own clauses once and no scalar or aggregate body. An output alias read in
 * `GROUP BY`, `HAVING`, `ORDER BY` or an argument of `GROUPING(…)` reads as
 * its item. An aggregate call in a select item, `HAVING` or `ORDER BY` is an
 * {@link InlineAggregate} when its arguments read only rows; any other
 * aggregate call refuses the demand.
 *
 * Under `replaced`, the walk reads the level as the compile rewrites it: an
 * expression outside aggregate calls whose structural key `replaced.rows`
 * holds reads as the row it maps to, and a `WHERE` conjunct whose key
 * `replaced.satisfied` holds is not read. A binding reads as the names its
 * body references, so an expression inside a binding body is not replaced.
 */
export function levelDemand(
  level: QueryNode | NodeRead,
  alias: string,
  table: Pick<ViewTableSpec, 'aggregates'>,
  spec: Pick<ViewSpec, 'scalars' | 'hidden' | 'aggregating'>,
  dialect: QueryDialect,
  replaced: ReplacedExpressions | null,
): LevelDemandResult {
  const read = NodeRead.from(level);
  const select = userSelectRead(read);
  if (select === undefined) {
    return {
      refusal: new LevelDemandRefusal('set_operation', read, 'is no select', dialect),
    };
  }
  const walk = new DemandWalk(select, alias, table, spec, dialect, replaced);
  return walk.run();
}

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The names one clause expression reads, whether output aliases read as
 * their items, and whether the clause admits inline aggregates.
 */
class Collector {
  readonly rows = new Set<string>();
  readonly aggregates = new Set<string>();
  readonly outer: boolean;
  /** Whether an aggregate call in the clause is an inline aggregate. */
  readonly admitsInline: boolean;
  #inline: Set<string> | undefined;

  constructor(outer: boolean, admitsInline: boolean) {
    this.outer = outer;
    this.admitsInline = admitsInline;
  }

  /** The structural keys of the inline aggregates the clause reads. */
  get inline(): ReadonlySet<string> {
    return this.#inline ?? NO_KEYS;
  }

  addInline(key: string): void {
    (this.#inline ??= new Set()).add(key);
  }

  /** Adds the names and inline keys `other` collected. */
  addAll(other: Collector): void {
    for (const row of other.rows) {
      this.rows.add(row);
    }
    for (const aggregate of other.aggregates) {
      this.aggregates.add(aggregate);
    }
    for (const key of other.inline) {
      this.addInline(key);
    }
  }
}

/** One walk of a select's clauses for {@link levelDemand}. */
class DemandWalk {
  readonly #select: NodeRead<QuerySelectNode>;
  readonly #alias: string;
  readonly #table: Pick<ViewTableSpec, 'aggregates'>;
  readonly #spec: Pick<ViewSpec, 'scalars' | 'hidden' | 'aggregating'>;
  readonly #dialect: QueryDialect;
  /** {@link ReplacedExpressions.rows}; `undefined` when it is empty. */
  readonly #replacedRows: ReadonlyMap<string, string> | undefined;
  /** {@link ReplacedExpressions.satisfied}; `undefined` when it is empty. */
  readonly #satisfied: ReadonlySet<string> | undefined;
  readonly #rows = new Set<string>();
  readonly #aggregates = new Set<string>();
  readonly #bindings = new Set<string>();
  readonly #inline = new Map<string, InlineAggregate>();
  /** The output aliases whose items the walk reads in place of the alias. */
  readonly #resolving = new Set<string>();
  /** The bindings whose references the walk is reading. */
  readonly #following = new Set<string>();
  #aliases: ReadonlyMap<string, NodeRead<QueryExpressionNode>> | undefined;
  #into: Collector | undefined;
  /** The inline aggregate whose arguments the walk is reading. */
  #within: NodeRead<QueryExpressionNode> | undefined;
  /** The bindings the arguments of {@link #within} read. */
  #withinBindings: Set<string> | undefined;
  /** Whether the walk reads a select item without an alias. */
  #inUnaliased = false;
  /** See {@link LevelDemand.unaliased}. */
  #unaliased: NodeRead<QueryExpressionNode> | undefined;
  #refusal: LevelDemandRefusal | undefined;

  constructor(
    select: NodeRead<QuerySelectNode>,
    alias: string,
    table: Pick<ViewTableSpec, 'aggregates'>,
    spec: Pick<ViewSpec, 'scalars' | 'hidden' | 'aggregating'>,
    dialect: QueryDialect,
    replaced: ReplacedExpressions | null,
  ) {
    this.#select = select;
    this.#alias = alias;
    this.#table = table;
    this.#spec = spec;
    this.#dialect = dialect;
    this.#replacedRows = replaced !== null && replaced.rows.size > 0 ? replaced.rows : undefined;
    this.#satisfied =
      replaced !== null && replaced.satisfied.size > 0 ? replaced.satisfied : undefined;
  }

  run(): LevelDemandResult {
    const select = this.#select;
    const { body } = select.node;
    const from = select.optional('from');
    if (
      body.with !== undefined ||
      from === undefined ||
      !from.is('identifier') ||
      joinedName(from.node.body) !== this.#alias
    ) {
      return this.#refused('relation', from ?? select, 'is not the table alone');
    }
    if (select.has('named_windows')) {
      return this.#refused('window', select, 'declares a named window');
    }
    const other = new Collector(false, true);
    for (const item of select.list('items')) {
      this.#item(item, other);
    }
    const filters: DemandedExpression[] = [];
    const where = select.optional('where');
    if (where !== undefined) {
      const satisfied = this.#satisfied;
      for (const conjunct of conjunctsOf(where)) {
        if (satisfied === undefined || !satisfied.has(conjunct.structuralKey)) {
          filters.push(this.#demanded(conjunct, false));
        }
      }
    }
    const grouping = groupByElements(select).map((element) => this.#demanded(element, true));
    const having = select.optional('having');
    const outer = new Collector(true, true);
    if (having !== undefined) {
      this.#walk(having, outer);
    }
    for (const sort of select.list('order_by')) {
      if (!(sort.is('sort') && isOrderByAllExpression(sort.node.body.expression))) {
        this.#walk(sort, outer);
      }
    }
    if (this.#refusal !== undefined) {
      return { refusal: this.#refusal };
    }
    const others = other.rows;
    for (const name of outer.rows) {
      others.add(name);
    }
    return {
      demand: new LevelDemand({
        rows: this.#rows,
        aggregates: this.#aggregates,
        inline: this.#inline,
        bindings: this.#bindings,
        grouping,
        filters,
        other: others,
        unaliased: this.#unaliased ?? null,
        foldsRows: foldsRows(select),
      }),
    };
  }

  #refused(
    code: LevelDemandRefusalCode,
    subject: NodeRead | string,
    what: string,
  ): LevelDemandResult {
    return { refusal: new LevelDemandRefusal(code, subject, what, this.#dialect) };
  }

  /**
   * Refuses the demand with the first refusal of the walk. Inside the
   * arguments of an inline aggregate, the aggregate call is the subject.
   */
  #refuse(code: LevelDemandRefusalCode, subject: NodeRead | string, what: string): void {
    if (this.#refusal !== undefined) {
      return;
    }
    const within = this.#within;
    this.#refusal =
      within === undefined
        ? new LevelDemandRefusal(code, subject, what, this.#dialect)
        : LevelDemandRefusal.ofAggregateCall(within, this.#dialect);
  }

  /** A `WHERE` or `GROUP BY` expression with the names it reads; `outer` when output aliases read as their items. */
  #demanded(read: NodeRead, outer: boolean): DemandedExpression {
    const collector = new Collector(outer, false);
    this.#walk(read, collector);
    return new DemandedExpression(read, collector.rows, collector.aggregates, collector.inline);
  }

  /** Walks a select item: its expression, without the alias. */
  #item(item: NodeRead, into: Collector): void {
    if (item.is('select_star')) {
      this.#refuse('dynamic_columns', item, 'selects every column');
      return;
    }
    if (item.is('aliased_select_item')) {
      this.#walk(item.field('item'), into);
      return;
    }
    this.#inUnaliased = true;
    this.#walk(item, into);
    this.#inUnaliased = false;
  }

  /** Walks the expressions of `read`, an expression or a clause node that holds them. */
  #walk(read: NodeRead, into: Collector): void {
    if (this.#refusal !== undefined) {
      return;
    }
    const enclosing = this.#into;
    this.#into = into;
    if (read.is('syntax')) {
      this.#text(read as NodeRead<QuerySyntaxNode>);
    } else if (isQueryExpressionNode(read.node)) {
      readExpressions(read as NodeRead<QueryExpressionNode>, this.#visit);
    } else {
      readExpressionsIn(read, this.#visit);
    }
    this.#into = enclosing;
  }

  /** Classifies one expression; returns whether to read its operands. */
  readonly #visit = (expression: NodeRead<QueryExpressionNode>): boolean => {
    if (this.#refusal !== undefined) {
      return false;
    }
    const replacedRows = this.#replacedRows;
    if (replacedRows !== undefined && this.#within === undefined) {
      const name = replacedRows.get(expression.structuralKey);
      if (name !== undefined) {
        this.#replacedRow(expression, name);
        return false;
      }
    }
    if (expression.is('identifier')) {
      const name = this.#columnName(expression);
      if (name !== undefined) {
        this.#name(name, this.#into!);
      }
      return false;
    }
    if (expression.is('aggregate_call')) {
      this.#aggregateCall(expression);
      return false;
    }
    if (expression.is('function_call')) {
      const { name } = expression.node.body;
      const leaf = typeof name === 'string' ? name : name[name.length - 1]!;
      if (leaf.toUpperCase() === 'GROUPING') {
        this.#groupingKeys(expression);
        return false;
      }
      if (this.#dialect.isAggregateFunction(leaf)) {
        this.#aggregateCall(expression);
        return false;
      }
      if (this.#dialect.isColumnMatcher(leaf)) {
        this.#refuse('dynamic_columns', expression, 'selects columns by pattern');
      } else if (this.#dialect.hasRelationArguments(leaf)) {
        this.#refuse('subquery', expression, 'names a relation in an argument');
      }
      return this.#refusal === undefined;
    }
    if (expression.is('over') || expression.is('window')) {
      this.#refuse('window', expression, 'evaluates a window function');
      return false;
    }
    if (
      expression.is('scalar_subquery') ||
      (expression.is('in') && 'subquery' in expression.node.body.source)
    ) {
      this.#refuse('subquery', expression, 'holds a subquery');
      return false;
    }
    if (expression.is('syntax')) {
      this.#text(expression);
      return false;
    }
    if (QueryMeasureNode.is(expression.node)) {
      this.#refuse('inline_aggregate', expression, 'is a measure the level reads inline');
      return false;
    }
    return true;
  };

  /** Records the row `name` that the level reads in place of the row expression `expression`. */
  #replacedRow(expression: NodeRead<QueryExpressionNode>, name: string): void {
    if (this.#inUnaliased) {
      this.#unaliased ??= expression;
    }
    this.#rows.add(name);
    this.#into!.rows.add(name);
  }

  /**
   * Records the aggregate call `call` as an inline aggregate of the clause the
   * walk reads, and reads its arguments once for each distinct call. Refuses
   * a call in a clause that admits none and a call inside another call.
   */
  #aggregateCall(call: NodeRead<QueryExpressionNode>): void {
    const into = this.#into!;
    if (this.#within !== undefined || !into.admitsInline) {
      this.#refuse('inline_aggregate', call, CALLS_AGGREGATE);
      return;
    }
    if (this.#inUnaliased) {
      this.#unaliased ??= call;
    }
    const key = call.structuralKey;
    into.addInline(key);
    if (this.#inline.has(key)) {
      return;
    }
    const args = new Collector(into.outer, false);
    this.#within = call;
    this.#into = args;
    readExpressionsIn(call, this.#visit);
    this.#into = into;
    this.#within = undefined;
    this.#inline.set(
      key,
      new InlineAggregate(call, key, args.rows, this.#withinBindings ?? NO_KEYS),
    );
    this.#withinBindings = undefined;
  }

  /**
   * Reads each `GROUPING(…)` argument as a grouping key, resolving output
   * aliases to their select items.
   */
  #groupingKeys(call: NodeRead<QueryExpressionNode>): void {
    const into = this.#into!;
    const keys = new Collector(true, false);
    this.#into = keys;
    readExpressionsIn(call, this.#visit);
    this.#into = into;
    into.addAll(keys);
  }

  /** Reads text the dialect only tokenizes, through its facts. */
  #text(read: NodeRead<QuerySyntaxNode>): void {
    const facts = this.#dialect.textFacts(read.node);
    if (facts?.selectsDynamicColumns === true) {
      this.#refuse('dynamic_columns', read, 'selects columns dynamically');
      return;
    }
    if (facts?.callsAggregate === true) {
      this.#refuse('inline_aggregate', read, CALLS_AGGREGATE);
      return;
    }
    if (facts?.free === undefined) {
      this.#refuse('unreadable', read, 'is text the dialect cannot read');
      return;
    }
    for (const name of facts.free) {
      this.#name(name, this.#into!);
    }
  }

  /** The column an identifier names: its bare name, or the name qualified by the table's alias. */
  #columnName(read: NodeRead<QueryIdentifierNode>): string | undefined {
    const path = read.node.body;
    if (typeof path === 'string') {
      return path;
    }
    if (path.length === 1) {
      return path[0]!;
    }
    if (path.length === 2 && path[0] === this.#alias) {
      return path[1]!;
    }
    this.#refuse('qualified_name', read, 'is qualified by a name other than the table');
    return undefined;
  }

  /**
   * Records the name `name`, read in a clause collected by `into`. Inside an
   * inline aggregate, a row is a row of the aggregate alone, and an aggregate
   * scalar refuses the demand.
   */
  #name(name: string, into: Collector): void {
    const aliases = into.outer ? (this.#aliases ??= selectAliases(this.#select)) : undefined;
    const item = aliases?.get(name);
    if (item !== undefined && !this.#resolving.has(name) && !namesItself(item, name)) {
      this.#resolving.add(name);
      // The item reads as it does in the select list, where aliases read as table names.
      const inner = new Collector(false, into.admitsInline);
      this.#walk(item, inner);
      into.addAll(inner);
      this.#resolving.delete(name);
      return;
    }
    const spec = this.#spec;
    if (spec.scalars.has(name) || spec.hidden.has(name)) {
      if (this.#within !== undefined) {
        (this.#withinBindings ??= new Set()).add(name);
      }
      if (spec.scalars.has(name)) {
        this.#binding(name, into);
      } else {
        this.#bindings.add(name);
      }
    } else if (this.#table.aggregates.has(name)) {
      if (this.#within !== undefined) {
        this.#refuse('inline_aggregate', name, CALLS_AGGREGATE);
        return;
      }
      this.#aggregates.add(name);
      into.aggregates.add(name);
    } else {
      if (this.#within === undefined) {
        this.#rows.add(name);
      }
      into.rows.add(name);
    }
  }

  /** Records the binding `name` and the names its body references. */
  #binding(name: string, into: Collector): void {
    this.#bindings.add(name);
    if (this.#following.has(name)) {
      return;
    }
    const spec = this.#spec;
    if (spec.aggregating.has(name)) {
      this.#refuse('inline_aggregate', name, 'is a binding that calls an aggregate function');
      return;
    }
    const { references } = spec.scalars.get(name)!;
    if (references === undefined) {
      this.#refuse('unreadable', name, 'is a binding whose references cannot be read');
      return;
    }
    this.#following.add(name);
    const bound = new Collector(false, false);
    for (const reference of references) {
      // A binding reads its own name as the name below it.
      if (reference === name) {
        continue;
      }
      this.#name(reference, bound);
    }
    this.#following.delete(name);
    into.addAll(bound);
  }
}

/** Whether the output item `item` is the bare name `name` itself. */
function namesItself(item: NodeRead<QueryExpressionNode>, name: string): boolean {
  return item.is('identifier') && pathName(item.node.body) === name;
}

/** The name an unqualified path spells, or `undefined` for a qualified one. */
function pathName(path: IdentifierPath): string | undefined {
  return typeof path === 'string' ? path : path.length === 1 ? path[0] : undefined;
}

/** The name a relation path spells, its segments joined as `soleFromTable` joins them. */
function joinedName(path: IdentifierPath): string {
  return typeof path === 'string' ? path : path.join('.');
}
