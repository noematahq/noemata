import { measureQueryWork } from '@noemata/telemetry';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { ComposedStatement, StatementHole } from '@noemata/sql/composed_statement.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';
import type { CompiledStatement } from './compile_statement.ts';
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
import { planId, planKey } from './plan_id.ts';
import { PlanExecution } from './plan_execution.ts';
import type { QueryPlan } from './query_plan.ts';
import { RegionComposition } from './region_composition.ts';
import { resourceUsesAttribute } from './resource_uses_attribute.ts';
import { resultOrdering } from './result_ordering.ts';

const NO_HOLD: Disposable = { [Symbol.dispose]() {} };

/**
 * Who owns the statement AST that a plan of a compile composes:
 * - `lifetime`: the caller's lifetime, such as a workflow run's. The statement
 *   stays open until the lifetime is disposed, and an execution in that time
 *   reads it. A lifetime that is disposed already plans as `closed` does.
 * - `closed`: no owner. The plan closes the statement when it has its
 *   identity, and each execution composes it again. A plan that is kept
 *   beyond one evaluation, or that is not executed, plans this way.
 *
 * A statement that its caller keeps across runs is prepared instead
 * (`DBEngine.prepare`).
 */
export type PlanTarget = { lifetime: DisposableStack } | { closed: true };

/** The {@link PlanTarget} of a plan whose statement no owner holds. */
export const CLOSED_PLAN: PlanTarget = { closed: true };

/**
 * The plan of a compiled statement for one run. The plan composes the
 * statement AST of the compile once, in a region of `options.regions`, and
 * takes its identity from the structural hash of that statement; it prints
 * no SQL. `options.target` owns the statement ({@link PlanTarget}). A plan
 * can outlive its target: it holds its identity and the compile, and
 * composes the statement again for a later execution.
 */
export function compiledPlan(
  driver: PlanDriver,
  compiled: CompiledStatement,
  options: { regions: ExecutionRegions; target: PlanTarget },
): QueryPlan {
  return measureQueryWork('render', () => {
    const { regions, target } = options;
    const lifetime = 'lifetime' in target && !target.lifetime.disposed ? target.lifetime : null;
    const region = regions.acquire();
    let composed: ComposedStatement;
    try {
      composed = composeIn(driver, compiled, region);
    } catch (error) {
      regions.release(region);
      throw error;
    }
    let plan: CompiledPlan;
    try {
      plan = new CompiledPlan(
        driver,
        compiled,
        regions,
        composed,
        resourceUsesAttribute(compiled.resources),
      );
      nodeAccounting?.engine?.recordPlan(plan, compiled);
      nodeAccounting?.engine?.recordComposition(plan);
    } catch (error) {
      composed[Symbol.dispose]();
      regions.release(region);
      throw error;
    }
    const close = (): void => {
      plan.close();
      composed[Symbol.dispose]();
      regions.release(region);
    };
    if (lifetime === null) {
      close();
    } else {
      lifetime.defer(close);
    }
    return plan;
  });
}

/**
 * The plan of a compile for one run ({@link compiledPlan}): the compile, the
 * holes, values and tables of its statement, the statement AST while the
 * lifetime that owns it lasts, and the SQL text once a reader asked for it.
 */
class CompiledPlan extends EnginePlan {
  readonly holes: readonly StatementHole[];
  /** The value of each position when the plan was made; a `lookup` hole that the compile's context did not hold holds `undefined`. */
  readonly values: readonly unknown[];
  readonly tables: ReadonlySet<string>;
  readonly statementKey: string;
  readonly id: string;
  readonly #driver: PlanDriver;
  readonly #compiled: CompiledQuery;
  readonly #regions: ExecutionRegions;
  #open: ComposedStatement | null;
  /** The interning table that {@link #open} references; `null` while no statement is open. */
  #openInterning: CompiledQuery['interning'] | null;
  #text: PlanText | undefined = undefined;
  #ordering: readonly TableOrderKey[] | undefined = undefined;
  #key: string | undefined = undefined;
  readonly #resourceUses: string | null;

  /**
   * The plan of `composed`, the statement that `compiledPlan` composed for
   * `compiled`, open until {@link close}. `resourceUses` is the
   * `noemata.db.resources` value of the compile (`resourceUsesAttribute`).
   */
  constructor(
    driver: PlanDriver,
    compiled: CompiledQuery,
    regions: ExecutionRegions,
    composed: ComposedStatement,
    resourceUses: string | null,
  ) {
    super();
    this.#resourceUses = resourceUses;
    this.holes = composed.holes;
    this.values = composed.statement.parameters;
    this.tables = composed.tables;
    this.statementKey = composed.statement.root.hash;
    this.id = planId(this.statementKey);
    this.#driver = driver;
    this.#compiled = compiled;
    this.#regions = regions;
    this.#open = composed;
    this.#openInterning = liveInterning(compiled.interning);
  }

  get key(): string {
    return (this.#key ??= planKey(this.statementKey, this.values));
  }

  override get resourceUses(): string | null {
    return this.#resourceUses;
  }

  /** The order of the result rows (`resultOrdering`), read once from the compiled tree. */
  get ordering(): readonly TableOrderKey[] {
    return (this.#ordering ??= resultOrdering(this.#compiled.node));
  }

  semantic(
    query: QueryNode,
    values: Readonly<Record<string, unknown>>,
    options?: { levels: boolean },
  ): ReturnType<QueryPlan['semantic']> {
    return semanticStatement(this.#driver, this.#compiled.interning, query, values, options);
  }

  /**
   * The statement AST that the plan composed, while the lifetime given to
   * `compiledPlan` lasts; `null` after it, and once the owner of the
   * interning table the statement references disposed the table.
   */
  get #live(): ComposedStatement | null {
    return this.#openInterning?.disposed === false ? this.#open : null;
  }

  /** Ends the reads of the statement that `compiledPlan` composed, which it disposes. */
  close(): void {
    this.#open = null;
    this.#openInterning = null;
  }

  /**
   * The open statement, which its lifetime owns, or a composition in a
   * region of `regions` that the execution disposes with the region.
   */
  open(regions: ExecutionRegions): PlanExecution {
    const live = this.#live;
    if (live !== null) {
      return new PlanExecution(live.statement.root, live.statement.regions, NO_HOLD);
    }
    const region = regions.acquire();
    let composed: ComposedStatement;
    try {
      composed = this.#compose(region);
    } catch (error) {
      regions.release(region);
      throw error;
    }
    return new PlanExecution(
      composed.statement.root,
      composed.statement.regions,
      new RegionComposition(composed, regions, region),
    );
  }

  /**
   * The SQL text of the statement, printed on the first read: from the open
   * statement, or from a composition in a region of the engine when the
   * statement was closed.
   */
  text(): PlanText {
    if (this.#text !== undefined) {
      return this.#text;
    }
    const live = this.#live;
    if (live !== null) {
      return (this.#text = this.#print(live));
    }
    const region = this.#regions.acquire();
    try {
      using composition = this.#compose(region);
      return (this.#text = this.#print(composition));
    } finally {
      this.#regions.release(region);
    }
  }

  /** Composes the statement AST in `region` again, with the plan's holes at the same positions. */
  #compose(region: ASTRegion): ComposedStatement {
    nodeAccounting?.engine?.recordComposition(this);
    return composeIn(this.#driver, this.#compiled, region);
  }

  #print(composed: ComposedStatement): PlanText {
    nodeAccounting?.engine?.recordPrint(this);
    return printPlanText(this.#driver, composed);
  }
}
