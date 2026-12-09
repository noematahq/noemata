import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { KeptASTStatement } from '@noemata/sql/ast/kept_ast.ts';
import type { ComposedStatement, StatementHole } from '@noemata/sql/composed_statement.ts';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { KeptStatement } from '@noemata/sql/kept_statement.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { rootLevelValues, type CompileReads } from './compile_reads.ts';
import {
  composeIn,
  EnginePlan,
  liveInterning,
  printPlanText,
  semanticStatement,
  type PlanDriver,
  type PlanText,
} from './engine_plan.ts';
import type { ExecutionRegions } from './execution_regions.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { KeptStatementHold } from './kept_statement_hold.ts';
import { planId, planKey } from './plan_id.ts';
import { PlanExecution } from './plan_execution.ts';
import { occurrenceHoles, PreparedShape } from './prepared_shape.ts';
import type { QueryPlan } from './query_plan.ts';
import { RegionComposition } from './region_composition.ts';
import { resourceUsesAttribute } from './resource_uses_attribute.ts';
import { resultOrdering } from './result_ordering.ts';
import type { ViewCompiledQuery, ViewCompiler } from './view_compiler.ts';

/**
 * The plan of one occurrence of a statement: the plan, the value of each
 * position of its statement for the occurrence, and the position of each
 * `lookup` hole of the statement by its name, or `null` when the plan lists
 * no positions and a reader finds a name in `plan.holes`.
 */
export interface OccurrencePlan {
  readonly plan: QueryPlan;
  readonly values: readonly unknown[];
  readonly positions: Readonly<Record<string, number>> | null;
}

/** What `PreparedStatement.prepare` composes and keeps a statement with. */
export interface PreparingEngine {
  readonly driver: PlanDriver;
  readonly compiler: ViewCompiler;
  /** The regions in which the preparation composes the statement before the table keeps it. */
  readonly regions: ExecutionRegions;
}

/**
 * The prepared form of an instance statement and the plan of each of its
 * occurrences: the kept statement, whose statement AST the compile's
 * interning table keeps in its kept region, shared with every prepared
 * statement of the table whose statement has the same root hash
 * (`QueryInterningTable.keepStatement`); the shape that the prepared
 * statements of the kept statement share ({@link shape}); the view instance
 * the statement compiled against; and the workflow's value vector.
 *
 * It is the entry of a cache of one entry on its `InstanceStatement`. Its
 * key is the view instance, the shape's compiler and reads
 * (`ViewCompiler.rereads`), and the live interning table that holds its
 * fragments. The `InstanceStatement` owns it, and the interning table lists
 * it (`QueryInterningTable.keepStatementAST`). A key mismatch replaces the
 * entry, and the `InstanceStatement` releases the replaced entry
 * (`QueryInterningTable.releaseStatementAST`). A table release drops the
 * fragments of entries that no mark visits after their instance nodes are
 * gone. An execution opened before release finishes using the entry's
 * fragments ({@link open}). A plan that holds a released entry composes its
 * source tree for each later execution. Its next occurrence prepares the
 * statement again.
 *
 * Its values do not change after it is built. An occurrence copies
 * {@link values} and fills the positions for statement parameters, root
 * level values, and suffixed nested level values such as burn-rate reading
 * windows ({@link occurrence}).
 */
export class PreparedStatement extends EnginePlan implements InternedHolder, KeptASTStatement {
  readonly kept: KeptStatement;
  /** The shape of {@link kept} (`KeptStatement.value`), or a shape of this statement's own compile. */
  readonly shape: PreparedShape;
  /** The view instance that the statement compiled against. */
  readonly instance: ViewInstanceNode;
  /**
   * The values of the statement's positions on every occurrence: the
   * workflow's constants, without those of the shape's occurrence holes,
   * whose positions an occurrence fills. A position of another name keeps the
   * compile's value: a value of the tree or of the route, or none, which a
   * caller resolves.
   */
  readonly values: readonly unknown[];
  keptIndex = -1;
  #marked = 0;
  /** Whether the interning table dropped the fragments (`dropAST`). */
  #released = false;

  private constructor(
    kept: KeptStatement,
    shape: PreparedShape,
    instance: ViewInstanceNode,
    values: readonly unknown[],
  ) {
    super();
    this.kept = kept;
    this.shape = shape;
    this.instance = instance;
    this.values = values;
  }

  /**
   * Prepares the compile `compiled` of an instance statement against
   * `instance`, which read `reads`. The preparation composes the statement in
   * a region of `engine.regions` and passes it to
   * `QueryInterningTable.keepStatement` of the compile's interning table,
   * which reuses a matching entry or copies the statement into its kept
   * region. The run region is released on every path. The prepared statement
   * takes the shape of the kept statement when its compile read what the
   * shape's compile read, and a shape of its own otherwise. `own` holds the
   * names of the statement's own parameters (`DBQueryContext.values`) whose
   * values the compile bound, which each occurrence binds again, as it binds
   * the root level's values (`CompileReads.rootValues`), the values of the
   * nested levels with a suffix (`CompileReads.nested`) and the bounds of
   * its routes.
   *
   * @throws {TypeError} for a compile against the process table or a
   *   disposed table, whose statement no store keeps.
   */
  static prepare(
    engine: PreparingEngine,
    compiled: ViewCompiledQuery,
    reads: CompileReads,
    instance: ViewInstanceNode,
    own: ReadonlySet<string>,
  ): PreparedStatement {
    const { driver, compiler, regions } = engine;
    const table = compiled.interning;
    if (table.parent === null || table.disposed) {
      throw new TypeError('A prepared statement composes into the kept region of a store table.');
    }
    const run = regions.acquire();
    let kept: KeptStatement;
    let values: unknown[];
    try {
      using composed = composeIn(driver, compiled, run);
      kept = table.keepStatement(composed, compiled.node);
      values = composed.statement.parameters.slice();
    } finally {
      regions.release(run);
    }
    let shape: PreparedShape;
    try {
      const holes = occurrenceHoles(kept.holes, reads, own);
      const known = kept.value instanceof PreparedShape ? kept.value : undefined;
      if (known !== undefined && known.matches(driver, compiler, reads, holes)) {
        shape = known;
        // The first occurrence binds the bounds of this compile's route choice.
        shape.adoptBounds(reads);
      } else {
        shape = new PreparedShape(
          reads,
          driver,
          compiler,
          regions,
          planId(kept.statementKey),
          resultOrdering(kept.source),
          holes,
          resourceUsesAttribute(compiled.resources),
        );
        if (known === undefined) {
          kept.value = shape;
        }
      }
    } catch (error) {
      // No prepared statement holds the use that `keepStatement` counted.
      table.releaseStatement(kept);
      throw error;
    }
    for (const { position } of shape.occurrenceHoles) {
      values[position] = undefined;
    }
    const prepared = new PreparedStatement(kept, shape, instance, values);
    nodeAccounting?.engine?.recordPlan(prepared, compiled);
    nodeAccounting?.engine?.recordComposition(prepared);
    return prepared;
  }

  get holes(): readonly StatementHole[] {
    return this.kept.holes;
  }

  override get resourceUses(): string | null {
    return this.shape.resourceUses;
  }

  get tables(): ReadonlySet<string> {
    return this.kept.tables;
  }

  get statementKey(): string {
    return this.kept.statementKey;
  }

  get id(): string {
    return this.shape.id;
  }

  /** The statement key with a digest of the workflow's constants ({@link values}). */
  get key(): string {
    return planKey(this.statementKey, this.values);
  }

  get ordering(): readonly TableOrderKey[] {
    return this.shape.ordering;
  }

  /**
   * Whether the interning table holds the fragments: it neither released
   * them nor was disposed. A later occurrence of a statement whose entry is
   * not live prepares the statement again.
   */
  get live(): boolean {
    return !this.#released && !this.kept.table.disposed;
  }

  /**
   * Marks the statement as released, releases its use of the kept statement
   * (`QueryInterningTable.releaseStatement`), and returns the fragments that
   * the interning table drops: those of the kept statement when this was its
   * last user, and none otherwise.
   */
  dropAST(): readonly ASTFragment[] {
    this.#released = true;
    return this.kept.table.releaseStatement(this.kept);
  }

  /**
   * The plan of the occurrence whose root context is `context`: a copy of
   * {@link values} with the value of each of the statement's own parameters
   * (`context.values`), of each value of the root level
   * (`rootLevelValues(context)`), of each value of a nested level with a
   * suffix (`CompileReads.nestedValues`), and of each bound of a route
   * (`PreparedShape.routeValue`) at its position. The bounds of a route are
   * those of the route choice that let this statement serve the occurrence
   * (`ViewCompiler.rereads`), or of the compile that prepared it, which the
   * shape holds for the prepared statements of every instance statement
   * that shares it: `InstanceStatement.plan` calls this method right after
   * that choice, without an await in between.
   */
  occurrence(context: DBQueryContext): OccurrencePlan {
    const values = this.values.slice();
    const own = context.values;
    let level: Readonly<Record<string, unknown>> | undefined;
    let nested: Readonly<Record<string, unknown>> | undefined;
    for (const { name, position, from } of this.shape.occurrenceHoles) {
      if (from === 'level') {
        level ??= rootLevelValues(context);
        values[position] = level[name];
      } else if (from === 'nested') {
        nested ??= this.#nestedValues(context);
        values[position] = nested[name];
      } else if (from === 'route') {
        values[position] = this.shape.routeValue(name);
      } else if (own !== undefined && Object.hasOwn(own, name)) {
        values[position] = own[name];
      }
    }
    return { plan: this, values, positions: this.kept.positions };
  }

  /**
   * Returns values bound by suffixed nested levels under `context`
   * (`CompileReads.nestedValues`).
   *
   * @throws {TypeError} when two levels of one suffix hold different values,
   *   which `ViewCompiler.rereads` and the compile that prepared the
   *   statement exclude.
   */
  #nestedValues(context: DBQueryContext): Readonly<Record<string, unknown>> {
    const values = this.shape.nestedValues(context);
    if (values === null) {
      throw new TypeError('The levels of one placeholder suffix hold different values.');
    }
    return values;
  }

  /**
   * Holds the kept statement for one execution, until the execution is
   * disposed: counts it as open on the table and on every table whose kept
   * fragments it references, so a release frees no chunk that the execution
   * reads. After the table released the statement, the execution composes
   * the source tree again in a region of `regions`, with the holes of the
   * kept statement (`KeptStatement.textParameters`). The execution
   * disposes the composition with the region.
   */
  open(regions: ExecutionRegions): PlanExecution {
    const { kept } = this;
    if (this.live) {
      return new PlanExecution(kept.root, kept.regions, new KeptStatementHold(kept));
    }
    // Positions do not depend on values. The second composition supplies
    // compile parameters embedded in text that the lexer cannot read.
    const tree = this.#compose(regions, undefined);
    if (tree.holes.length === kept.holes.length) {
      return tree.execution;
    }
    tree.execution[Symbol.dispose]();
    return this.#compose(regions, kept.textParameters(tree.holes.length)).execution;
  }

  /** An execution of the source tree of {@link kept}, composed with `parameters` in a region of `regions`. */
  #compose(
    regions: ExecutionRegions,
    parameters: Readonly<Record<string, unknown>> | undefined,
  ): { execution: PlanExecution; holes: readonly StatementHole[] } {
    const { kept } = this;
    const region = regions.acquire();
    let composed: ComposedStatement;
    try {
      composed = this.shape.driver.queryDialect.ast(kept.source, {
        region,
        levels: false,
        parameters,
        interning: liveInterning(kept.table),
      });
    } catch (error) {
      regions.release(region);
      throw error;
    }
    return {
      execution: new PlanExecution(
        composed.statement.root,
        composed.statement.regions,
        new RegionComposition(composed, regions, region),
      ),
      holes: composed.holes,
    };
  }

  /**
   * The SQL text of the kept statement (`KeptStatement.text`), which every
   * prepared statement of the kept statement reads: a placeholder stands for
   * each position, the workflow's constants included, and a reader binds
   * {@link values} or an occurrence's values (`textParameters`).
   *
   * A reader such as the provenance of a result table can ask for the text
   * after the table dropped the fragments of a kept statement that never
   * printed. The statement's source tree is then composed again in a region
   * of the engine and printed, and nothing holds that text.
   */
  text(): PlanText {
    const { kept } = this;
    if (kept.printed) {
      return kept.text(this.shape.driver.queryDialect);
    }
    nodeAccounting?.engine?.recordPrint(this);
    if (kept.held) {
      return kept.text(this.shape.driver.queryDialect);
    }
    const { driver, regions } = this.shape;
    const region = regions.acquire();
    try {
      using composed = driver.queryDialect.ast(kept.source, {
        region,
        levels: false,
        parameters: undefined,
        interning: liveInterning(kept.table),
      });
      return printPlanText(driver, composed);
    } finally {
      regions.release(region);
    }
  }

  semantic(
    query: QueryNode,
    values: Readonly<Record<string, unknown>>,
    options?: { levels: boolean },
  ): ReturnType<QueryPlan['semantic']> {
    return semanticStatement(this.shape.driver, this.kept.table, query, values, options);
  }

  /**
   * Stamps the statement with `mark`, and passes the shape, the view
   * instance, and the source tree of the kept statement
   * (`KeptStatement.source`) to it.
   */
  markInterned(mark: InternedMark): void {
    this.#marked = mark.epoch;
    mark.holder(this.shape);
    mark.node(this.instance);
    mark.node(this.kept.source);
  }

  markedIn(mark: InternedMark): boolean {
    return this.#marked === mark.epoch;
  }
}
