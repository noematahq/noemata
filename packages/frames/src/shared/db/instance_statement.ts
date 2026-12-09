import { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { AnalysisContext } from '@noemata/sql/analysis_context.ts';
import type { FreePlaceholder, FreePlaceholderDialect } from '@noemata/sql/free_placeholders.ts';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { QueryNode, QueryQueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { bindingParameters } from './build_view_spec.ts';
import { CLOSED_PLAN } from './compiled_plan.ts';
import type { DBEngine } from './db_engine.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import type { OccurrencePlan, PreparedStatement } from './prepared_statement.ts';
import { resultColumnSources } from './result_column_sources.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';

/** The engine methods that plan an instance statement. */
export type InstanceStatementEngine = Pick<
  DBEngine,
  'compiler' | 'compileStatement' | 'plan' | 'prepare' | 'planDemandTime'
>;

/**
 * A statement that an instance node builds once and runs in every run: the
 * statement's query, the facts of the query, and its prepared form. The
 * instance node that holds the statement is its single owner. A detection
 * instance node kept by its `DetectionStepNode` holds one for each statement
 * its runs plan with fixed text. These include source selects for threshold,
 * extract, changes, sightings, and value observations; burn-rate
 * evaluations, whose readings bind their windows under placeholder suffixes
 * of their own (`CompileReads.nested`); changes findings and
 * cursors; seen-set advances and output rows; value-change rows; predicate
 * flags; alert transitions and projections; and emit projections. A run
 * passes the instance statement in place of its query (`StatementInput`) and
 * plans it with {@link plan}.
 *
 * A run reads the tables and the free placeholders of the query before it
 * plans, which the query caches (`QueryInvocationNode.cachedTables`), so
 * the statements of workflows that share an interned query read one copy.
 */
export class InstanceStatement implements InternedHolder {
  readonly query: QueryInvocationNode<QueryQueryExpressionNode>;

  /**
   * The prepared forms of the statement, one per route its compiles chose.
   * `#prepared` holds the form of the last compile that the statement
   * prepared, and is `null` before that compile. `#otherRoutes` holds the
   * forms of the other routes. A statement with one route holds the shared
   * empty array in `#otherRoutes` and allocates no array of its own.
   *
   * This is a cache. Its key is the route of each level that rollups answer
   * (raw, or a rollup variant and the window ends that read raw rows), with
   * the view instance, the compiler and the other reads of the entry's shape
   * (`ViewCompiler.rereads`) and the live interning table that holds the
   * entry's fragments. Its bound is one entry per route combination of the
   * installed variants of the matched declarations and their four edge
   * shapes, plus the raw route; a statement whose levels read no rollup
   * holds one entry. This statement owns it. A compile whose reads other
   * than its routes differ from an entry's replaces and releases that entry
   * (`QueryInterningTable.releaseStatementAST`). Entries from an older
   * discovery or another instance therefore do not accumulate. The
   * interning table drops fragments of entries whose instance node is gone
   * during its next release.
   */
  #prepared: PreparedStatement | null = null;
  /** The prepared forms of the statement's other routes. The comment on `#prepared` describes both fields. */
  #otherRoutes: readonly PreparedStatement[] = NO_PREPARED;
  /**
   * See {@link columnSources}. A cache of one value without a key, which this
   * statement owns. A statement without renamed columns holds the shared
   * empty map.
   */
  #columnSources: ReadonlyMap<string, string> | undefined;
  /**
   * The arena bytes that the statement's last result needed, which sizes the
   * result block of its next worker task (`QueryExecuteOptions.resultSize`).
   */
  readonly resultSize = new ArenaResultSize();

  /**
   * @throws {TypeError} when `query` is not a template invocation. The
   *   statement compiler prepares only the compile of an invocation.
   */
  constructor(query: QueryQueryExpressionNode) {
    if (!QueryInvocationNode.is(query)) {
      throw new TypeError('An instance statement requires a template invocation.');
    }
    this.query = query as QueryInvocationNode<QueryQueryExpressionNode>;
  }

  /** The tables that the query reads (`referencedTables`), which the query caches. */
  readTables(context: AnalysisContext): ReadonlySet<string> {
    return this.query.cachedTables(context);
  }

  /** The placeholders that the query leaves free (`QueryNodeBase.freePlaceholders`), which the query caches. */
  freePlaceholders(dialect: FreePlaceholderDialect): readonly FreePlaceholder[] {
    return this.query.cachedFreePlaceholders(dialect);
  }

  /** The result columns of the query that rename a column (`resultColumnSources`), read once. */
  get columnSources(): ReadonlyMap<string, string> {
    return (this.#columnSources ??= resultColumnSources(this.query));
  }

  /**
   * The plan of one occurrence of the statement against `instance` under the
   * root context `context` with `options`, and the values of the
   * occurrence. The prepared form serves an occurrence whose compile reads
   * what its compile read (`ViewCompiler.rereads`): the occurrence neither
   * compiles, composes nor hashes. Otherwise the statement compiles, and
   * prepares the compile when its reads let a later compile make it again
   * (`CompiledStatement.reads`) and its interning table is not the process
   * table; a compile that cannot be prepared plans without a kept statement.
   * A prepared form whose plan demand record is due
   * (`PreparedShape.demandReportAt`, `DBEngine.planDemandTime`) does not
   * serve the occurrence, so the engine reports the compile that prepares it
   * again.
   */
  plan(
    engine: InstanceStatementEngine,
    instance: ViewInstanceNode,
    context: DBQueryContext,
    options: ViewCompileOptions,
  ): OccurrencePlan {
    const last = this.#prepared;
    const others = this.#otherRoutes;
    if (last !== null) {
      const now = engine.planDemandTime();
      if (
        last.live &&
        last.shape.demandReportAt > now &&
        engine.compiler.rereads(last, instance, context, options)
      ) {
        nodeAccounting?.recordCall(this.query, 'compileInstanceStatement', true);
        return last.occurrence(context);
      }
      for (let index = 0; index < others.length; index++) {
        const entry = others[index]!;
        if (
          entry.live &&
          entry.shape.demandReportAt > now &&
          engine.compiler.rereads(entry, instance, context, options)
        ) {
          nodeAccounting?.recordCall(this.query, 'compileInstanceStatement', true);
          return entry.occurrence(context);
        }
      }
    }
    const compiled = engine.compileStatement(instance, this, context, options);
    const table = compiled.interning;
    if (compiled.reads === null || table.parent === null || table.disposed) {
      const plan = engine.plan(compiled, CLOSED_PLAN);
      return { plan, values: plan.values, positions: null };
    }
    const entry = engine.prepare(
      compiled,
      compiled.reads,
      instance,
      ownParameters(context, [
        engine.compiler.parameters(instance),
        bindingParameters(instance.lowered.bindings),
      ]),
    );
    table.keepStatementAST(entry);
    const prepared = last === null ? NO_PREPARED : [last, ...others];
    const kept = prepared.filter(
      (other) =>
        other.live &&
        other.instance === entry.instance &&
        other.shape.compiler === entry.shape.compiler &&
        other.shape.sameReads(entry.shape, false) &&
        !other.shape.sameReads(entry.shape),
    );
    nodeAccounting?.recordPrepared(
      this.query,
      prepared.find((other) => !kept.includes(other)) ?? null,
      entry,
    );
    this.#prepared = entry;
    this.#otherRoutes = kept.length === 0 ? NO_PREPARED : kept;
    for (const other of prepared) {
      if (other.live && !kept.includes(other)) {
        other.kept.table.releaseStatementAST(other);
      }
    }
    return entry.occurrence(context);
  }

  /** Passes the query and the prepared forms to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.query);
    if (this.#prepared !== null) {
      mark.holder(this.#prepared);
    }
    for (const entry of this.#otherRoutes) {
      mark.holder(entry);
    }
  }
}

const NO_PREPARED: readonly PreparedStatement[] = [];

/**
 * The statement of a compile. A query node is a statement that the caller
 * built for the compile: no object holds it after the run, so nothing
 * prepares it. An {@link InstanceStatement} is a statement that an instance
 * node holds across runs, which keeps its prepared form.
 */
export type StatementInput = QueryNode | InstanceStatement;

/** The query of `statement`. */
export function statementQuery(statement: StatementInput): QueryNode {
  return statement instanceof InstanceStatement ? statement.query : statement;
}

/** Passes `statement` to `mark`: the instance statement with its prepared form, or the query. */
export function markStatement(statement: StatementInput, mark: InternedMark): void {
  if (statement instanceof InstanceStatement) {
    mark.holder(statement);
  } else {
    mark.node(statement);
  }
}

/**
 * Returns an {@link InstanceStatement} when the node's owner keeps the node
 * across runs (`kept`), or returns `query` for a node built for one run.
 */
export function statementOf<Q extends QueryQueryExpressionNode>(
  query: Q,
  kept: boolean,
): Q | InstanceStatement {
  return kept ? new InstanceStatement(query) : query;
}

/**
 * The names of the statement's own parameters in `context` whose values a
 * compile binds: those that none of `overriding` holds. The compile binds the
 * route's values over them (`PlanCompilation.parameters`), and the root
 * level binds the values of the view's parameter bindings over them
 * (`levelParameters`).
 */
function ownParameters(
  context: DBQueryContext,
  overriding: readonly Readonly<Record<string, unknown>>[],
): ReadonlySet<string> {
  const own = new Set<string>();
  for (const name in context.values) {
    if (!overriding.some((values) => Object.hasOwn(values, name))) {
      own.add(name);
    }
  }
  return own;
}
