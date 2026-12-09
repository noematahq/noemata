import type { QueryFragment, RenderedFragment } from '@noemata/sql/query_fragment.ts';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CompiledStatement } from '@noemata/frames/shared/db/compile_statement.ts';
import type { PlanTarget } from '@noemata/frames/shared/db/compiled_plan.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import type { QueryExecuteOptions, QueryPlan } from '@noemata/frames/shared/db/query_plan.ts';

/**
 * Returns an engine that assigns `kind` to direct queries and plan executions.
 * The supplied kind overrides the call site's kind. Workflow runs use
 * `workflow` so admission and telemetry identify their queries as background
 * work. Metadata lookups retain their `autocomplete` or `schema` kind. Plan
 * executions use `lifetime`, which the caller disposes when the run ends.
 * Prepared statements keep their own statements because the caller owns them.
 */
export function withQueryKind(
  engine: DBEngine,
  kind: DBQueryKind,
  lifetime: DisposableStack | null,
): DBEngine {
  return new QueryKindEngine(engine, kind, lifetime);
}

/** The engine that {@link withQueryKind} returns. A workflow run creates one. */
class QueryKindEngine implements DBEngine {
  readonly #engine: DBEngine;
  readonly #kind: DBQueryKind;
  readonly #lifetime: DisposableStack | null;

  constructor(engine: DBEngine, kind: DBQueryKind, lifetime: DisposableStack | null) {
    this.#engine = engine;
    this.#kind = kind;
    this.#lifetime = lifetime;
  }

  get dialect(): DBEngine['dialect'] {
    return this.#engine.dialect;
  }

  get queryDialect(): DBEngine['queryDialect'] {
    return this.#engine.queryDialect;
  }

  get measurementSettings(): DBEngine['measurementSettings'] {
    return this.#engine.measurementSettings;
  }

  get compiler(): DBEngine['compiler'] {
    return this.#engine.compiler;
  }

  get viewDialect(): DBEngine['viewDialect'] {
    return this.#engine.viewDialect;
  }

  resolveQueryOptions(
    ...args: Parameters<DBEngine['resolveQueryOptions']>
  ): ReturnType<DBEngine['resolveQueryOptions']> {
    return this.#engine.resolveQueryOptions(...args);
  }

  render(...args: Parameters<DBEngine['render']>): ReturnType<DBEngine['render']> {
    return this.#engine.render(...args);
  }

  query(
    query: QueryFragment | RenderedFragment,
    options: QueryOptions & { format: 'arrow' },
  ): Promise<Table>;
  query<TRow>(query: QueryFragment | RenderedFragment, options: QueryOptions): Promise<TRow[]>;
  query(
    query: QueryFragment | RenderedFragment,
    options: QueryOptions,
  ): Promise<Table | unknown[]> {
    return this.#engine.query(query, { ...options, kind: this.#kind });
  }

  discover(...args: Parameters<DBEngine['discover']>): ReturnType<DBEngine['discover']> {
    return this.#engine.discover(...args);
  }

  compileStatement(
    ...args: Parameters<DBEngine['compileStatement']>
  ): ReturnType<DBEngine['compileStatement']> {
    return this.#engine.compileStatement(...args);
  }

  setRevision(revision: string): void {
    this.#engine.setRevision(revision);
  }

  plan(compiled: CompiledStatement, target: PlanTarget): QueryPlan {
    const lifetime = this.#lifetime;
    return this.#engine.plan(compiled, lifetime === null ? target : { lifetime });
  }

  planDemandTime(): number {
    return this.#engine.planDemandTime();
  }

  prepare(...args: Parameters<DBEngine['prepare']>): ReturnType<DBEngine['prepare']> {
    return this.#engine.prepare(...args);
  }

  execute(plan: QueryPlan, options?: QueryExecuteOptions): ReturnType<DBEngine['execute']> {
    return this.#engine.execute(plan, { ...options, kind: this.#kind, lifetime: this.#lifetime });
  }

  executeInMemory(
    plan: Parameters<DBEngine['executeInMemory']>[0],
    tables: Parameters<DBEngine['executeInMemory']>[1],
    options: Parameters<DBEngine['executeInMemory']>[2],
  ): ReturnType<DBEngine['executeInMemory']> {
    return this.#engine.executeInMemory(plan, tables, {
      ...options,
      kind: this.#kind,
      lifetime: this.#lifetime,
    });
  }

  metadata(...args: Parameters<DBEngine['metadata']>): ReturnType<DBEngine['metadata']> {
    return this.#engine.metadata(...args);
  }
}
