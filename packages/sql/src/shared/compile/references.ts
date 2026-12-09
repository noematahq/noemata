import type { AnalysisContext } from '../analysis_context.ts';
import {
  levelContextIn,
  QueryMeasureNode,
  type QueryAggregateCallNode,
  type QueryExpressionNode,
  type QueryNode,
  type QueryOverNode,
  type QueryRelationNode,
  type QueryRenderedWindowNode,
  type QuerySelectNode,
} from '../query_node.ts';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import type { QueryNodeVisitor } from '../query_node_visitor.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import { tableFunctionParts } from '../table_function_table.ts';
import { NodeContext } from '../node_context.ts';
import type { ExpressionFacts } from './expression_facts.ts';

/** An identifier path: a bare name, or the segments of a qualified name. */
export type IdentifierPath = string | readonly string[];

/** A nested query level that the walk records without entering. */
export interface NestedLevel {
  /** The level as the walk reached it. */
  node: QueryNode;
  /** The invocations the walk read the level in, which hold its slot values, outside every level frame. */
  environment: NodeContext;
  /** Whether the level has a render context and binds its own references. */
  context: boolean;
}

/** A construct that reads names the walk cannot list. */
export type UnresolvedScope =
  /** An unqualified `*`, as a select item or as the argument of an aggregate other than `count`. */
  | 'wildcard'
  /** A call that names a relation in an argument, such as `in(x, t)`. */
  | 'relation_arguments'
  /** A call that selects columns by pattern, such as `COLUMNS('^x')`. */
  | 'column_matcher'
  /** An `OVER w` that reads a named window. */
  | 'window_reference';

/**
 * One reference found at a query level, in source order. An identifier can
 * occur in a value position (a select item, predicate, or join condition), a
 * relation position (a `FROM` table), or as a `*` qualifier. Entries also
 * include names from tokenized SQL text, nested levels that the walk does not
 * enter, and constructs whose names the walk cannot list.
 */
export type LevelEntry =
  | { identifier: IdentifierPath; position: 'value' | 'relation' | 'star' }
  | {
      /** Every name the text's tokens spell. */
      text: ReadonlySet<string>;
      /** See {@link OpaqueTextFacts.free}. */
      free: ReadonlySet<string> | undefined;
    }
  | { nested: NestedLevel }
  | { unresolved: UnresolvedScope };

/** References found in one query-level walk. */
export interface LevelReferences {
  /** References in source order, which determines the order of derived names. */
  readonly entries: readonly LevelEntry[];
  /** Whether the level holds text the dialect cannot read. */
  readonly opaque: boolean;
}

/** Which nested levels a reader includes. */
export type NestedLevels =
  /** The node's own level only. */
  | 'own'
  /** Contextless levels, recursively; levels with a context bind their own references. */
  | 'contextless'
  /** Every nested level, recursively. */
  | 'all';

/** The names a reader derives from identifier paths. */
export type NameForm =
  /** A qualified path as its leaf and as its joined form, so `db.t` matches `t` and `db.t`. */
  | 'leaf_and_joined'
  /** A qualified path as its joined form only. */
  | 'joined';

/**
 * Walks the references of `node`'s own level, read in `environment`. An
 * invocation reads as its prepared body, with each slot read through the
 * invocation's arguments, and a parsed text leaf reads as its parse.
 */
export function levelReferences(
  node: QueryNode,
  context: AnalysisContext,
  environment: NodeContext = NodeContext.empty,
): LevelReferences {
  return walkLevel(node, context, environment, NAMES).references;
}

/**
 * The names `node`'s own level references, read in `environment`: each
 * identifier as its leaf and its joined form, and the tokens of text the
 * dialect only tokenizes. `undefined` when the level holds text the dialect
 * cannot read.
 */
export function levelNames(
  node: QueryNode,
  context: AnalysisContext,
  environment: NodeContext = NodeContext.empty,
): ReadonlySet<string> | undefined {
  return ownNames(levelReferences(node, context, environment));
}

/** What one walk of a level records. */
export interface LevelRecords {
  /** Whether the walk records the level's references. */
  readonly names: boolean;
  /** Whether the walk records the level's expression facts. */
  readonly facts: boolean;
  /** Whether the walk reads the `FROM` relation of a select level. */
  readonly from: boolean;
}

const NAMES: LevelRecords = { names: true, facts: false, from: true };

const NAMES_OUTSIDE_FROM: LevelRecords = { names: true, facts: false, from: false };

/**
 * The references of `select`'s own level outside its `FROM` relation, read in
 * `environment`; see {@link levelReferences}.
 */
export function levelReferencesOutsideFrom(
  select: QuerySelectNode,
  context: AnalysisContext,
  environment: NodeContext,
): LevelReferences {
  return walkLevel(select, context, environment, NAMES_OUTSIDE_FROM).references;
}

/** What one walk of a level found. A part that the walk did not record is empty. */
export interface LevelWalk {
  references: LevelReferences;
  facts: ExpressionFacts;
}

/** Walks `node`'s own level once, read in `environment`, recording what `records` names. */
export function walkLevel(
  node: QueryNode,
  context: AnalysisContext,
  environment: NodeContext,
  records: LevelRecords,
): LevelWalk {
  const walk = new ReferenceWalk(context, records);
  walk.level(node, environment);
  return { references: walk.references(), facts: walk.facts() };
}

/**
 * The names of a level's own references, as {@link levelNames} returns them:
 * `undefined` when the level holds text the dialect cannot read.
 */
export function ownNames(level: LevelReferences): ReadonlySet<string> | undefined {
  if (level.opaque) {
    return undefined;
  }
  const names = new Set<string>();
  for (const entry of level.entries) {
    if ('identifier' in entry) {
      addNames(entry.identifier, 'leaf_and_joined', names);
    } else if ('text' in entry) {
      for (const name of entry.free ?? entry.text) {
        names.add(name);
      }
    }
  }
  return names;
}

/** The names a qualified path could reference: its leaf and its joined form. */
export function pathNames(path: IdentifierPath): ReadonlySet<string> {
  const names = new Set<string>();
  addNames(path, 'leaf_and_joined', names);
  return names;
}

function addNames(path: IdentifierPath, form: NameForm, names: Set<string>): void {
  if (typeof path === 'string') {
    names.add(path);
    return;
  }
  if (path.length === 0) {
    return;
  }
  // A matching entry may be unqualified (a CSE, or a CTE over an unqualified
  // table: `tbl`) or keyed by the joined physical-table name (`db.tbl`). A
  // bare leading segment (`db`) is never recorded as a name: it would retain
  // an entry that merely shares the namespace name.
  if (form === 'leaf_and_joined') {
    names.add(path[path.length - 1]!);
  }
  names.add(path.join('.'));
}

/** The names a reader collects over a node and the nested levels it includes. */
export interface ReferencedNames {
  /** The referenced names, in the reader's {@link NameForm}. */
  names: ReadonlySet<string>;
  /** The first segment of each qualified identifier and `*` qualifier. */
  qualifiers: ReadonlySet<string>;
  /** Whether a walked level holds text the dialect cannot read. */
  opaque: boolean;
}

/** How a reader turns level references into names. */
export interface ReferenceReader {
  levels: NestedLevels;
  /** The form of identifiers in value positions and of `*` qualifiers. */
  values: NameForm;
  /** The form of identifiers in relation positions. */
  relations: NameForm;
}

/**
 * Collects the names a node references for `reader` from `level`, the
 * references of its own level, and from the level references of the nested
 * levels the reader includes.
 */
export function referencedNames(
  level: LevelReferences,
  context: AnalysisContext,
  reader: ReferenceReader,
): ReferencedNames {
  const collected = new CollectedNames();
  gather(level, context, reader.values, reader.relations, {
    own: reader.levels === 'own' ? collected : undefined,
    contextless: reader.levels === 'contextless' ? collected : undefined,
    all: reader.levels === 'all' ? collected : undefined,
  });
  return collected;
}

/** The names of a node and its nested levels, with and without the levels that have a context. */
export interface NestedNames {
  /** The names a reader with `levels: 'contextless'` collects. */
  contextless: ReferencedNames;
  /** The names a reader with `levels: 'all'` collects. */
  all: ReferencedNames;
}

/**
 * {@link referencedNames} for a reader of `form` with `levels: 'contextless'`
 * and with `levels: 'all'`, from one walk of each level.
 */
export function nestedNames(
  level: LevelReferences,
  context: AnalysisContext,
  form: NameForm,
): NestedNames {
  const contextless = new CollectedNames();
  const all = new CollectedNames();
  gather(level, context, form, form, { own: undefined, contextless, all });
  return { contextless, all };
}

/** The collectors one walk fills, by the nested levels each includes. */
interface Collectors {
  own: CollectedNames | undefined;
  contextless: CollectedNames | undefined;
  all: CollectedNames | undefined;
}

/**
 * Adds the names of `level` to every collector in `into`, and the names of
 * each nested level to the collectors that include it. A collector is opaque
 * when a level it includes holds text the dialect cannot read.
 */
function gather(
  level: LevelReferences,
  context: AnalysisContext,
  values: NameForm,
  relations: NameForm,
  into: Collectors,
): void {
  const { own, contextless, all } = into;
  if (level.opaque) {
    if (own !== undefined) {
      own.opaque = true;
    }
    if (contextless !== undefined) {
      contextless.opaque = true;
    }
    if (all !== undefined) {
      all.opaque = true;
    }
  }
  for (const entry of level.entries) {
    if ('nested' in entry) {
      const inner = entry.nested.context ? undefined : contextless;
      if (inner !== undefined || all !== undefined) {
        const nested = levelReferences(entry.nested.node, context, entry.nested.environment);
        gather(nested, context, values, relations, { own: undefined, contextless: inner, all });
      }
      continue;
    }
    if (own !== undefined) {
      addEntry(entry, values, relations, own);
    }
    if (contextless !== undefined) {
      addEntry(entry, values, relations, contextless);
    }
    if (all !== undefined) {
      addEntry(entry, values, relations, all);
    }
  }
}

/** The names {@link referencedNames} collects. Each set is created with its first name. */
class CollectedNames implements ReferencedNames {
  #names: Set<string> | undefined;
  #qualifiers: Set<string> | undefined;
  opaque = false;

  get names(): ReadonlySet<string> {
    return this.#names ?? NO_NAMES;
  }

  get qualifiers(): ReadonlySet<string> {
    return this.#qualifiers ?? NO_NAMES;
  }

  /** The set of names, created on the first call. */
  nameSet(): Set<string> {
    return (this.#names ??= new Set());
  }

  /** Adds the first segment of a qualified `path` as a qualifier. */
  addQualifier(path: IdentifierPath): void {
    if (typeof path !== 'string' && path.length > 1) {
      (this.#qualifiers ??= new Set()).add(path[0]!);
    }
  }
}

/** The names of a reader that collects none. */
const NO_NAMES: ReadonlySet<string> = new Set();

/** Adds the names of an identifier or text entry; other entries add none. */
function addEntry(
  entry: LevelEntry,
  values: NameForm,
  relations: NameForm,
  collected: CollectedNames,
): void {
  if ('identifier' in entry) {
    addNames(
      entry.identifier,
      entry.position === 'relation' ? relations : values,
      collected.nameSet(),
    );
    collected.addQualifier(entry.identifier);
  } else if ('text' in entry) {
    // Use free names when the dialect resolved the gap's full scope; lambda
    // parameters are then excluded from the references.
    for (const name of entry.free ?? entry.text) {
      collected.nameSet().add(name);
    }
  }
}

/**
 * The unqualified names a level's references read from its scope, excluding
 * names it binds, such as lambda parameters. Returns `undefined` when the
 * scope cannot be read in full: the level holds opaque text, a qualified
 * path, a nested query, `*`, a column matcher, a call with a relation
 * argument, or a named window.
 */
export function freeNames(level: LevelReferences): ReadonlySet<string> | undefined {
  if (level.opaque) {
    return undefined;
  }
  const names = new Set<string>();
  for (const entry of level.entries) {
    if ('identifier' in entry) {
      const { identifier } = entry;
      if (
        entry.position === 'star' ||
        (typeof identifier !== 'string' && identifier.length !== 1)
      ) {
        return undefined;
      }
      names.add(typeof identifier === 'string' ? identifier : identifier[0]!);
    } else if ('text' in entry) {
      if (entry.free === undefined) {
        return undefined;
      }
      for (const name of entry.free) {
        names.add(name);
      }
    } else {
      return undefined;
    }
  }
  return names;
}

/** What the walk of a select's clauses passes to each clause. */
interface ClauseWalk {
  readonly walk: ReferenceWalk;
  readonly context: NodeContext;
  /** The select's `FROM` relation, which reads as a relation. */
  readonly from: QueryNode | undefined;
}

/**
 * Walks one query level, classifying `FROM` subtrees as relations. It records
 * the level's references, its expression facts, or both.
 */
class ReferenceWalk {
  readonly #context: AnalysisContext;
  readonly #entries: LevelEntry[] = [];
  #opaque = false;
  /** How many native forms enclose the node being walked. */
  #native = 0;
  /** Whether the walk records references; off while a measure's authored operands are walked. */
  #names: boolean;
  /** Whether the walk records facts; off while a measure's parsed operands are walked. */
  #facts: boolean;
  /** How many windows enclose the node being walked. */
  #windows = 0;
  #aggregate = false;
  #window = false;
  readonly #partitions: (readonly QueryExpressionNode[])[] = [];
  #partitionUnknown = false;
  #unfiltered = false;
  readonly #filters: QueryExpressionNode[] = [];

  /** Whether the walk reads the `FROM` relation of a select root. */
  readonly #from: boolean;

  constructor(context: AnalysisContext, records: LevelRecords) {
    this.#context = context;
    this.#names = records.names;
    this.#facts = records.facts;
    this.#from = records.from;
  }

  level(root: QueryNode, environment: NodeContext): void {
    environment.each(root, (node, context) => this.#level(node, context));
  }

  references(): LevelReferences {
    return { entries: this.#entries, opaque: this.#opaque };
  }

  facts(): ExpressionFacts {
    return {
      aggregate: this.#aggregate,
      window: this.#window,
      windowPartitions: this.#window && !this.#partitionUnknown ? this.#partitions : undefined,
      filters: this.#unfiltered ? undefined : this.#filters,
    };
  }

  #push(entry: LevelEntry): void {
    if (this.#names) {
      this.#entries.push(entry);
    }
  }

  /** Records an aggregate call: outside a window, an aggregate with its filter. */
  #aggregateCall(node: QueryAggregateCallNode, context: NodeContext): void {
    if (!this.#facts) {
      return;
    }
    if (this.#windows > 0) {
      this.#unfiltered = true;
      return;
    }
    this.#aggregate = true;
    const filter = context.readOptional(node.body.filter);
    if (filter === undefined) {
      this.#unfiltered = true;
    } else {
      this.#filters.push(filter.environment.wrap(filter.node) as QueryExpressionNode);
    }
  }

  /** Records a window and its partition; `undefined` keys when the partition cannot be read. */
  #partition(keys: readonly QueryExpressionNode[] | undefined): void {
    this.#window = true;
    this.#unfiltered = true;
    if (keys === undefined) {
      this.#partitionUnknown = true;
    } else {
      this.#partitions.push(keys);
    }
  }

  /** Text that may call an aggregate over every row. */
  #textAggregate(): void {
    if (this.#facts) {
      this.#aggregate = true;
      this.#unfiltered = true;
    }
  }

  /** The nodes of `list` read in `context`, each held so it reads the same outside it. */
  static #readList(list: readonly QueryNode[], context: NodeContext): QueryExpressionNode[] {
    return context
      .readList(list)
      .map((read) => read.environment.wrap(read.node) as QueryExpressionNode);
  }

  /** Walks the children of `node` inside a window. */
  #underWindow(node: QueryNode, context: NodeContext): void {
    this.#windows++;
    ReferenceWalk.#children(node, this, context);
    this.#windows--;
  }

  static #over(node: QueryOverNode, walk: ReferenceWalk, context: NodeContext): void {
    if (walk.#facts) {
      const window = context.read(node.body.window);
      walk.#partition(
        window.node.kind === 'window_reference'
          ? undefined
          : ReferenceWalk.#readList(
              (window.node.body as { partition_by?: QueryNode[] }).partition_by ?? [],
              window.environment,
            ),
      );
    }
    walk.#underWindow(node, context);
  }

  static #renderedWindow(
    node: QueryRenderedWindowNode,
    walk: ReferenceWalk,
    context: NodeContext,
  ): void {
    if (walk.#facts) {
      walk.#partition(ReferenceWalk.#readList(node.body.partition_by ?? [], context));
    }
    walk.#underWindow(node, context);
  }

  /**
   * A measure's references are those of its parsed operands, because its
   * `parse` leaves their authored text unchanged. Its facts are those of the
   * authored operands, whose text facts tell whether they call an aggregate.
   */
  #measure(node: QueryMeasureNode, context: NodeContext): void {
    const names = this.#names;
    const facts = this.#facts;
    if (facts) {
      this.#names = false;
      ReferenceWalk.#children(node, this, context);
      this.#names = names;
    }
    if (names) {
      this.#facts = false;
      for (const operand of node.body.measure.operands) {
        this.#value(operand.parse(this.#context), context);
      }
      this.#facts = facts;
    }
  }

  #level(root: QueryNode, context: NodeContext): void {
    if (root.kind === 'select') {
      const clauses: ClauseWalk = { walk: this, context, from: root.body.from };
      root.someChild(ReferenceWalk.#walkClause, clauses);
    } else if (root.kind === 'set_operation' || root.kind === 'values') {
      context.someChild(root, ReferenceWalk.#walkValue, this);
    } else if (!QuerySlotNode.is(root)) {
      this.#value(root, context);
    }
  }

  /**
   * Visits `node` read in `context` with `handlers`. A slot or an invocation
   * reads as the nodes it stands for, each element of a list value in turn;
   * an unbound slot reads as nothing.
   */
  #visit(
    node: QueryNode,
    context: NodeContext,
    handlers: QueryNodeVisitor<void, ReferenceWalk>,
  ): void {
    if (QuerySlotNode.is(node) || QueryInvocationNode.is(node)) {
      context.each(node, (read, at) => {
        if (!QuerySlotNode.is(read)) {
          at.visit(read, handlers, this);
        }
      });
      return;
    }
    context.visit(node, handlers, this);
  }

  /** Walks a clause of a select: its `FROM` relation as a relation, any other as a value. */
  static #walkClause(child: QueryNode, clauses: ClauseWalk): boolean {
    if (child === clauses.from) {
      if (clauses.walk.#from) {
        clauses.walk.#relation(child, clauses.context);
      }
    } else {
      clauses.walk.#value(child, clauses.context);
    }
    return false;
  }

  /** Walks `child` as a value, for `NodeContext.someChild`. */
  static #walkValue(child: QueryNode, context: NodeContext, walk: ReferenceWalk): boolean {
    context.visit(child, ReferenceWalk.#values, walk);
    return false;
  }

  #value(node: QueryNode, context: NodeContext): void {
    this.#visit(node, context, ReferenceWalk.#values);
  }

  #relation(node: QueryRelationNode | QueryNode, context: NodeContext): void {
    this.#visit(node, context, ReferenceWalk.#relations);
  }

  /** Walks the children of `node` as values. */
  static #children(node: QueryNode, walk: ReferenceWalk, context: NodeContext): void {
    context.someChild(node, ReferenceWalk.#walkValue, walk);
  }

  static #nothing(): void {}

  /** Records a nested level with the environment it is read in. */
  static #nested(node: QueryNode, walk: ReferenceWalk, context: NodeContext): void {
    if (walk.#names) {
      walk.#entries.push({
        nested: {
          node,
          // The level's own walk starts outside every level frame and parser, as a walk of the
          // level alone does.
          environment: context.withFramesOf(NodeContext.empty),
          context: levelContextIn(node, context) !== undefined,
        },
      });
    }
  }

  /** The handlers that record a leaf or a nested level read in `position`. */
  static #leaves(position: 'value' | 'relation') {
    return {
      param: ReferenceWalk.#nothing,
      placeholder: ReferenceWalk.#nothing,
      literal: ReferenceWalk.#nothing,
      interval_literal: ReferenceWalk.#nothing,
      window_reference: (_node, walk) => {
        walk.#push({ unresolved: 'window_reference' });
      },
      identifier: (node, walk) => {
        walk.#push({ identifier: node.body, position });
      },
      select_star: (node, walk, context) => {
        if (!walk.#names) {
          return;
        }
        const qualifier = context.readOptional(node.body.qualifier)?.node;
        walk.#push(
          qualifier === undefined || qualifier.kind !== 'identifier'
            ? { unresolved: 'wildcard' }
            : { identifier: qualifier.body, position: 'star' },
        );
      },
      syntax: (node, walk) => {
        const facts = walk.#context.parser.textFacts(node);
        if (facts === undefined) {
          if (walk.#names) {
            walk.#opaque = true;
          }
          walk.#textAggregate();
          return;
        }
        walk.#push({ text: facts.names, free: facts.free });
        if (facts.callsAggregate) {
          walk.#textAggregate();
        }
      },
      select: ReferenceWalk.#nested,
      set_operation: ReferenceWalk.#nested,
      values: ReferenceWalk.#nested,
      unbound: ReferenceWalk.#nothing,
      over: ReferenceWalk.#over,
      window: ReferenceWalk.#renderedWindow,
    } satisfies Partial<QueryNodeVisitor<void, ReferenceWalk>>;
  }

  /**
   * Records references from value nodes. For calls whose arguments are
   * traversed but whose column names cannot be listed, records the reason.
   */
  static readonly #values: QueryNodeVisitor<void, ReferenceWalk> = {
    ...ReferenceWalk.#leaves('value'),
    native: (node, walk, context) => {
      walk.#native++;
      walk.#value(node.body.node, context);
      walk.#native--;
    },
    macro: (node, walk, context) => {
      if (QueryMeasureNode.is(node)) {
        walk.#measure(node, context);
        return;
      }
      ReferenceWalk.#children(node, walk, context);
    },
    aggregate_call: (node, walk, context) => {
      // A plain `count(*)` node counts rows and reads no column. Any other `*`
      // argument reads every column, and so does a `count(*)` inside a native
      // form, whose source spelling the dialect renders in place of the node.
      if (
        'star' in node.body.arguments &&
        (walk.#native > 0 || [node.body.name].flat().at(-1)!.toLowerCase() !== 'count')
      ) {
        walk.#push({ unresolved: 'wildcard' });
      }
      walk.#aggregateCall(node, context);
      ReferenceWalk.#children(node, walk, context);
    },
    function_call: (node, walk, context) => {
      if (walk.#names) {
        const name = [node.body.name].flat().at(-1)!;
        if (walk.#context.catalogs.hasRelationArguments(name)) {
          walk.#push({ unresolved: 'relation_arguments' });
        } else if (walk.#context.catalogs.isColumnMatcher(name)) {
          walk.#push({ unresolved: 'column_matcher' });
        }
      }
      ReferenceWalk.#children(node, walk, context);
    },
    cte: ReferenceWalk.#children,
    cse: ReferenceWalk.#children,
    window_specification: ReferenceWalk.#children,
    named_window: ReferenceWalk.#children,
    binary: ReferenceWalk.#children,
    unary: ReferenceWalk.#children,
    coalesce: ReferenceWalk.#children,
    case: ReferenceWalk.#children,
    cast: ReferenceWalk.#children,
    subscript: ReferenceWalk.#children,
    row: ReferenceWalk.#children,
    scalar_subquery: ReferenceWalk.#children,
    like: ReferenceWalk.#children,
    in: ReferenceWalk.#children,
    between: ReferenceWalk.#children,
    is_null: ReferenceWalk.#children,
    select_item: ReferenceWalk.#children,
    aliased_select_item: ReferenceWalk.#children,
    sort: ReferenceWalk.#children,
    expressions: ReferenceWalk.#children,
    grouping_sets: ReferenceWalk.#children,
    group_by_clause: ReferenceWalk.#children,
    node_list: ReferenceWalk.#children,
    rollup: ReferenceWalk.#children,
    cube: ReferenceWalk.#children,
    aliased_relation: ReferenceWalk.#children,
    table_function: ReferenceWalk.#children,
    join: ReferenceWalk.#children,
  };

  /**
   * Walks a table function's table arguments as relations and its other
   * arguments as values. List slots in `args` contribute their values'
   * elements, each walked in the environment it is read in; a node that
   * the table function reads inside an argument is walked in that
   * argument's environment.
   */
  #tableFunction(name: string, args: readonly QueryExpressionNode[], context: NodeContext): void {
    const reads = context.readList(args);
    const nodes = reads.map((read) => read.node as QueryExpressionNode);
    const { tableArguments, values } = tableFunctionParts(name, nodes, this.#context.catalogs);
    // `tableArguments` and the leading `values` are `nodes` in argument order; the values of a
    // nested table function call follow, read in `context`.
    let table = 0;
    for (const read of reads) {
      if (tableArguments[table] === read.node) {
        this.#relation(read.node, read.environment);
        table++;
      }
    }
    let next = 0;
    for (const read of reads) {
      if (values[next] === read.node) {
        this.#value(read.node, read.environment);
        next++;
      }
    }
    for (; next < values.length; next++) {
      this.#value(values[next]!, context);
    }
  }

  /** A relation's sides are relations, and its join condition and other children are values. */
  static readonly #relations: QueryNodeVisitor<void, ReferenceWalk> = {
    ...ReferenceWalk.#leaves('relation'),
    aliased_relation: (node, walk, context) => walk.#relation(node.body.relation, context),
    table_function: (node, walk, context) =>
      walk.#tableFunction(node.body.name, node.body.arguments, context),
    join: (node, walk, context) => {
      const { body: join } = node;
      if ('cross' in join) {
        walk.#relation(join.cross.left, context);
        walk.#relation(join.cross.right, context);
        return;
      }
      const sides =
        'inner' in join
          ? join.inner
          : 'left' in join
            ? join.left
            : 'right' in join
              ? join.right
              : join.full;
      walk.#relation(sides.left, context);
      walk.#relation(sides.right, context);
      if ('on' in sides.condition) {
        walk.#value(sides.condition.on, context);
      }
    },
    native: ReferenceWalk.#children,
    macro: ReferenceWalk.#children,
    cte: ReferenceWalk.#children,
    cse: ReferenceWalk.#children,
    window_specification: ReferenceWalk.#children,
    named_window: ReferenceWalk.#children,
    binary: ReferenceWalk.#children,
    unary: ReferenceWalk.#children,
    coalesce: ReferenceWalk.#children,
    case: ReferenceWalk.#children,
    cast: ReferenceWalk.#children,
    subscript: ReferenceWalk.#children,
    row: ReferenceWalk.#children,
    scalar_subquery: ReferenceWalk.#children,
    function_call: ReferenceWalk.#children,
    aggregate_call: (node, walk, context) => {
      walk.#aggregateCall(node, context);
      ReferenceWalk.#children(node, walk, context);
    },
    like: ReferenceWalk.#children,
    in: ReferenceWalk.#children,
    between: ReferenceWalk.#children,
    is_null: ReferenceWalk.#children,
    select_item: ReferenceWalk.#children,
    aliased_select_item: ReferenceWalk.#children,
    sort: ReferenceWalk.#children,
    expressions: ReferenceWalk.#children,
    grouping_sets: ReferenceWalk.#children,
    group_by_clause: ReferenceWalk.#children,
    node_list: ReferenceWalk.#children,
    rollup: ReferenceWalk.#children,
    cube: ReferenceWalk.#children,
  };
}
