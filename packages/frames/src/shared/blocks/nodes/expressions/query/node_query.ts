import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import {
  q,
  type QueryIdentifierNode,
  type QueryQueryExpressionNode,
  type QueryRenderContext,
} from '@noemata/sql/query_node.ts';
import type { ContextSlotValue } from '@noemata/sql/query_template_slot.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { QuerySettings } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_settings.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { InstanceStatement } from '../../../../db/instance_statement.ts';
import type { QueryLevelOptions, QueryLevelTag } from '../../../../db/query_level_context.ts';
import {
  levelContexts,
  normalizeSettings,
  type LoweredQuery,
  type QueryAmbientContext,
} from './lower_query_expression.ts';
import { StructuredQueryNode, type StructuredQueryWalk } from './structured_query_node.ts';

/** A level's options, or a function of the instant a run resolves relative bounds against. */
export type NodeQueryLevelOptions = QueryLevelOptions | ((now: number) => QueryLevelOptions);

const NO_BINDINGS: ReadonlySet<string> = new Set();
const NO_CTE_BINDINGS: ReadonlyMap<string, string> = new Map();

/** One level of a {@link StructuredNodeQueryNode}. */
export interface NodeQueryLevel {
  tag: QueryLevelTag;
  /** The level's options in a run that gives none ({@link NodeQueryRunValues.options}). */
  options: NodeQueryLevelOptions;
  /** The index of the enclosing level in {@link StructuredNodeQueryNode.queryLevels}; `null` for the root. */
  parent: number | null;
}

/** The levels of a statement with a single `query` level and no options. */
const SINGLE_QUERY_LEVEL: readonly NodeQueryLevel[] = [{ tag: 'query', options: {}, parent: null }];

/** Expressions bound as external tables, by the identifier the statement reads. */
export type NodeQueryTables = ReadonlyArray<readonly [string, AbstractExpression]>;

const NO_TABLES: NodeQueryTables = [];

/**
 * The identifier a pipeline step reads its driving relation under. The
 * structured query walk binds a `from:` expression under the same name.
 */
export const NODE_QUERY_SOURCE = '__inline_from';

/** {@link NODE_QUERY_SOURCE} as the relation a statement selects from. */
export const NODE_QUERY_SOURCE_RELATION: QueryIdentifierNode = q.cached.ident(NODE_QUERY_SOURCE);

/** The arguments a statement takes after its contexts: none when `A` is `void`. */
export type NodeQueryArguments<A> = void extends A ? [args?: A] : [args: A];

/**
 * Builds the statement from the render context of each level, in level
 * order, and the arguments of the run ({@link NodeQueryRunValues.arguments}).
 * A statement that an instance node holds across runs is returned as its
 * `InstanceStatement`, which keeps the statement's compiles. A statement
 * that the call builds is returned as its query.
 */
export type NodeQueryStatement<A = void> = (
  contexts: readonly ContextSlotValue[],
  ...args: NodeQueryArguments<A>
) => QueryQueryExpressionNode | InstanceStatement;

/** The levels, statement, settings, and tables of a {@link StructuredNodeQueryNode}. */
export interface StructuredNodeQueryBody<A> {
  /** The levels in pre-order, each parent before its nested levels. */
  readonly levels: readonly NodeQueryLevel[];
  readonly statement: NodeQueryStatement<A>;
  /** The statement settings, before the dialect normalizes them. */
  readonly settings: QuerySettings;
  /**
   * The expressions every run binds as external tables, such as the tables
   * of an authored sub-query the statement reads. A run binds its own tables
   * before these ({@link NodeQueryRunValues.tables}).
   */
  readonly tables: NodeQueryTables;
  /**
   * The values of the parameters the statement reads, from the arguments of
   * the run, which the run's root context carries (`DBQueryContext.values`);
   * `null` for a statement that reads none.
   */
  readonly parameters: NodeQueryParameters<A> | null;
}

/** The values of a statement's parameters, by name, from the arguments of a run. */
export type NodeQueryParameters<A> = (
  ...args: NodeQueryArguments<A>
) => Readonly<Record<string, unknown>>;

/**
 * The options of a run's levels by level index, in place of the levels' own
 * options. A level past the end or with an `undefined` entry reads its own.
 */
export type NodeQueryRunOptions = readonly (NodeQueryLevelOptions | undefined)[];

/** The values one run of a {@link StructuredNodeQueryNode} passes beside the node. */
export interface NodeQueryRunValues<A> {
  /** The expressions the run binds as external tables, before the node's own tables. */
  readonly tables?: NodeQueryTables;
  /** The options the run chooses in place of some levels' own, such as a bucket resolution. */
  readonly options?: NodeQueryRunOptions;
  /** The values the statement binds besides the level contexts, such as the occurrence's end. */
  readonly arguments?: A;
}

/**
 * One run of `query`: the node, which every run shares, and the values of the
 * run. `arguments` is required when the statement reads arguments.
 */
export type NodeQueryRun<A = void> = NodeQueryRunValues<A> & {
  readonly query: StructuredNodeQueryNode<A>;
} & (void extends A ? unknown : { readonly arguments: A });

/**
 * A node query whose statement reads no arguments, or any run of a node
 * query, as `@expr/node_query` accepts it. A statement's arguments make its
 * node a subtype of `StructuredNodeQueryNode<never>`, so a run of any node
 * matches, and a node that reads arguments runs only inside a run.
 */
export type NodeQueryStep =
  | StructuredNodeQueryNode
  | (NodeQueryRunValues<unknown> & { readonly query: StructuredNodeQueryNode<never> });

/**
 * Passes the node of `run`, its tables and its arguments to `mark`, and the
 * level options that are functions, which the mark records as values it
 * cannot enter. The tables are expressions of any type, which the mark
 * walks. `markArguments` passes the arguments of the statement, and is not
 * called for a run without arguments. A level's options that are no
 * function hold a resolution, a transform and a window.
 */
export function markNodeQueryRun<A>(
  run: NodeQueryRun<A>,
  mark: InternedMark,
  markArguments: (args: A, mark: InternedMark) => void,
): void {
  markRun(run, mark, markArguments as (args: unknown, mark: InternedMark) => void);
}

/** {@link markNodeQueryRun} of a run of any statement. */
function markRun(
  {
    tables,
    options,
    arguments: args,
    query,
  }: MarkedFields<
    Exclude<NodeQueryStep, StructuredNodeQueryNode>,
    { tables: 'mark'; options: 'mark'; arguments: 'mark'; query: 'mark' }
  >,
  mark: InternedMark,
  markArguments: (args: unknown, mark: InternedMark) => void,
): void {
  if (tables !== undefined) {
    mark.value(tables);
  }
  if (options !== undefined) {
    for (const option of options) {
      if (typeof option === 'function') {
        mark.value(option);
      }
    }
  }
  if (args !== undefined) {
    markArguments(args, mark);
  }
  mark.node(query);
}

/** Passes `args`, the arguments of a statement whose type the caller does not know, to `mark`. */
function markUntypedArguments(args: unknown, mark: InternedMark): void {
  mark.value(args);
}

/**
 * Passes `step` to `mark`: the node, or a run of it
 * ({@link markNodeQueryRun}). A step does not state the type of its
 * arguments, so the mark walks them.
 */
export function markNodeQueryStep(step: NodeQueryStep, mark: InternedMark): void {
  if (step instanceof StructuredNodeQueryNode) {
    mark.node(step);
  } else {
    markRun(step, mark, markUntypedArguments);
  }
}

/** The values of a run that passes only the node. */
const NO_RUN_VALUES: NodeQueryRunValues<unknown> = {};

/** `step` as a run: a node alone runs with no values beside it. */
export function nodeQueryRun(step: NodeQueryStep): Exclude<NodeQueryStep, StructuredNodeQueryNode> {
  return step instanceof StructuredNodeQueryNode ? { query: step } : step;
}

/**
 * A query whose statement is built from query nodes. The `@expr/node_query`
 * compiler runs it in place of a structured query expression: each run
 * resolves the render context of every level against the ambient window and
 * filters, and passes the contexts and the run's arguments to
 * {@link statement}. One node serves every run: a run passes its tables,
 * level options, and arguments beside the node ({@link NodeQueryRun}).
 */
export class StructuredNodeQueryNode<A = void> extends StructuredQueryNode<
  NodeQueryRunValues<unknown>,
  StructuredNodeQueryBody<A>
> {
  #walk: StructuredQueryWalk<NodeQueryRunValues<unknown>> | undefined;

  constructor(options: {
    levels: readonly NodeQueryLevel[];
    statement: NodeQueryStatement<A>;
    settings?: QuerySettings;
    tables?: NodeQueryTables;
    parameters?: NodeQueryParameters<A>;
  }) {
    if (options.levels.length === 0 || options.levels[0]!.parent !== null) {
      throw new TypeError('A node query requires a root level first.');
    }
    super('structured_query', {
      levels: options.levels,
      statement: options.statement,
      settings: options.settings ?? {},
      tables: options.tables ?? NO_TABLES,
      parameters: options.parameters ?? null,
    });
  }

  /**
   * The statement of a node query is a function, which the mark does not
   * enter: it binds a template that a module holds, or a statement that the
   * instance node of the query holds and passes to the mark itself.
   */
  override markInterned(_mark: InternedMark): void {}

  /** See {@link StructuredNodeQueryBody.levels}. */
  get queryLevels(): readonly NodeQueryLevel[] {
    return this.body.levels;
  }

  /** See {@link StructuredNodeQueryBody.settings}. */
  get settings(): QuerySettings {
    return this.body.settings;
  }

  /** See {@link StructuredNodeQueryBody.tables}. */
  get tables(): NodeQueryTables {
    return this.body.tables;
  }

  get statement(): NodeQueryStatement<A> {
    return this.body.statement;
  }

  /** The walk of a run that passes only the node: its own tables, with no value expressions. */
  get walk(): StructuredQueryWalk<NodeQueryRunValues<unknown>> {
    return (this.#walk ??= {
      tableBindings: this.tables,
      fromBindingIds: NO_BINDINGS,
      cteBindings: NO_CTE_BINDINGS,
      tableValues: [],
      valueExpressions: [],
      reconstruct: () => NO_RUN_VALUES,
    });
  }

  /** Node queries have no `from` slots to substitute. */
  withFromRelations(): never {
    throw new TypeError('A node query has no `from` slot bindings.');
  }

  /**
   * The walk of `run`: `source` under {@link NODE_QUERY_SOURCE} when it is
   * not `null`, then the run's tables, then the node's own tables, as
   * external-table bindings. The reconstruction is `run`, whose arguments
   * {@link NodeQueryRun} types.
   */
  runWalk(
    run: NodeQueryRunValues<unknown>,
    source: AbstractExpression | null,
  ): StructuredQueryWalk<NodeQueryRunValues<unknown>> {
    const tables = run.tables ?? NO_TABLES;
    return {
      tableBindings:
        source === null
          ? [...tables, ...this.tables]
          : [[NODE_QUERY_SOURCE, source], ...tables, ...this.tables],
      fromBindingIds: NO_BINDINGS,
      cteBindings: NO_CTE_BINDINGS,
      tableValues: [],
      valueExpressions: [],
      reconstruct: () => run,
    };
  }

  /**
   * Resolves the render context of each level against `ambient`, with the
   * level options of `run` when it gives them, and builds the statement from
   * the contexts and the arguments of `run`. The root context carries the
   * level contexts and the values of the statement's parameters. The
   * statement settings are normalized for `dialect`.
   */
  lower(
    run: NodeQueryRunValues<unknown>,
    ambient: QueryAmbientContext,
    dialect: QueryDialect,
  ): LoweredQuery {
    const contexts = levelContexts(
      this.queryLevels,
      ambient,
      ambient.now ?? Date.now(),
      run.options ?? null,
    );
    const settings: QuerySettings = {};
    normalizeSettings(settings, this.settings, dialect);
    const { parameters } = this.body;
    const statement = this.bindStatement(this.renderContexts, run);
    const instanceStatement = statement instanceof InstanceStatement ? statement : null;
    return {
      node: statement instanceof InstanceStatement ? statement.query : statement,
      instanceStatement,
      context: {
        ...contexts[0]!,
        levels: contexts,
        ...(parameters !== null && {
          values: parameters(...([run.arguments] as NodeQueryArguments<A>)),
        }),
      },
      ...(Object.keys(settings).length > 0 && { settings }),
    };
  }

  /**
   * The render context each level's node carries, in level order: the
   * context that names the level (`QueryRenderContext.level`). The values of a
   * run's level contexts arrive with the root context the run compiles under
   * (`DBQueryContext.levels`), so every run binds the same contexts.
   */
  get renderContexts(): readonly QueryRenderContext[] {
    return (this.#renderContexts ??= this.queryLevels.map((_, level): QueryRenderContext =>
      Object.freeze({ level }),
    ));
  }
  #renderContexts: readonly QueryRenderContext[] | undefined;

  /** The statement bound with the render context of each level and the arguments of `run`. */
  bindStatement(
    contexts: readonly ContextSlotValue[],
    run: NodeQueryRunValues<unknown>,
  ): QueryQueryExpressionNode | InstanceStatement {
    // `NodeQueryRun` requires the arguments of a statement that reads them.
    return this.statement(contexts, ...([run.arguments] as NodeQueryArguments<A>));
  }

  static override is(value: unknown): value is StructuredNodeQueryNode {
    return value instanceof StructuredNodeQueryNode;
  }
}

/**
 * A single-level {@link StructuredNodeQueryNode} whose statement takes the
 * root level's context and the run's arguments. A run passes its tables.
 */
export function singleLevelQuery<A = void>(
  statement: (
    context: ContextSlotValue,
    ...args: NodeQueryArguments<A>
  ) => QueryQueryExpressionNode | InstanceStatement,
  options: { settings?: QuerySettings; parameters?: NodeQueryParameters<A> } = {},
): StructuredNodeQueryNode<A> {
  return new StructuredNodeQueryNode<A>({
    levels: SINGLE_QUERY_LEVEL,
    statement: ([context], ...args) => statement(context, ...args),
    ...options,
  });
}

/**
 * A statement that a run passes to a {@link boundStatementQuery}: the
 * instance statement that a kept instance node built, or the query of one
 * that a run built.
 */
export type BoundStatement = QueryQueryExpressionNode | InstanceStatement;

/**
 * A single-level node query whose run passes its statement, bound once with
 * the query's root render context: every run binds the same context
 * ({@link StructuredNodeQueryNode.renderContexts}), so the statement is the
 * same node in every run.
 */
export function boundStatementQuery(): StructuredNodeQueryNode<BoundStatement> {
  return singleLevelQuery<BoundStatement>((_context, statement) => statement);
}

/** The internal expression that runs a {@link StructuredNodeQueryNode}. */
export const NODE_QUERY_TYPE = '@expr/node_query';

/** `query`, or one run of a node query, as an `@expr/node_query` expression. */
export function nodeQueryExpression(query: NodeQueryStep): Expression {
  const type: string = NODE_QUERY_TYPE;
  return { [type]: query } as Expression;
}
