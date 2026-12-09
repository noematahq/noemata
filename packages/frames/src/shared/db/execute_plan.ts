import type { Observable } from 'rxjs';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import type { InMemoryLiteral } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import { isPromise } from '@noemata/std/is_promise.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import { runAbortable } from '../blocks/util/run_abortable.ts';
import type { DBDriver } from './db_driver.ts';
import type { DBEngine } from './db_engine.ts';
import type { QueryExecuteOptions, QueryPlan } from './query_plan.ts';
import type { ExecutionRegions } from './execution_regions.ts';
import type { InMemoryEngine } from './in_memory_engine.ts';
import { runInMemoryPlan, tryInMemoryQuery } from './in_memory_query.ts';
import type { InMemoryExecutor } from './in_memory_executor.ts';
import { EnginePlan, textParameters } from './engine_plan.ts';
import { requireLookupValues } from './plan_values.ts';

/**
 * Runs `plan` on `engine`: in memory when its inline tables answer it, and on
 * the database otherwise. Subscribing runs it, and unsubscribing cancels it.
 * `driver.bind` renders the readable statement for the in-memory span.
 * `inMemory.engine` plans and runs the statement AST that the plan opens
 * for the execution (`EnginePlan.open`): a kept statement, the one the plan
 * holds open, or a composition in a region of `inMemory.regions`.
 * The SQL text of the plan is read for a database request, and by the
 * readers of an in-memory execution that record it. Both run with
 * `options.values`, or the plan's own values, and an execution throws
 * `UnboundPlaceholderError` before either when a `lookup` hole has no value.
 */
export function executePlan(
  engine: Pick<DBEngine, 'dialect' | 'resolveQueryOptions' | 'query'>,
  driver: Pick<DBDriver, 'bind'>,
  plan: QueryPlan,
  options: QueryExecuteOptions,
  inMemory: { engine: InMemoryEngine<unknown>; regions: ExecutionRegions },
): Observable<Table> {
  const statement = EnginePlan.of(plan);
  const externalTables = new Map<string, Table>(options.tables ?? []);
  const kind = options.kind ?? 'panel';
  // Deferred so the in-memory decision is made per subscription, and the
  // engine request's signal aborts when the subscriber drops.
  const values = options.values ?? statement.values;
  return runAbortable((signal) => {
    requireLookupValues(statement.holes, values);
    const local = tryInMemoryQuery(
      engine,
      driver,
      {
        kind,
        statement,
        values,
        externalTables,
        options,
      },
      {
        signal,
        engine: inMemory.engine,
        regions: inMemory.regions,
        lifetime: options.lifetime ?? null,
        resultSize: options.resultSize ?? null,
      },
    );
    // The rows are in the order of the statement's `ORDER BY`, on the database
    // and in memory alike.
    const ordering = statement.ordering;
    const output = (table: Table): Table => table.withOrdering(ordering);
    const remote = (): Promise<Table> => {
      signal.throwIfAborted();
      nodeAccounting?.engine?.recordDatabaseRequest(statement);
      const text = statement.text();
      const resources = statement.resourceUses;
      const result: Promise<Table> = engine.query(
        {
          sql: text.sql,
          parameters: textParameters(text, values),
          placeholders: text.placeholders,
        },
        {
          kind,
          format: 'arrow',
          data: externalTables,
          signal,
          settings: options.settings,
          timeout: options.timeout,
          allColumns: options.allColumns,
          ...(resources !== null && { resources }),
        },
      );
      return result.then(output);
    };
    if (local === undefined) {
      return remote();
    }
    // A worker that refuses the plan resolves with `undefined`.
    return isPromise(local)
      ? local.then((table) => (table === undefined ? remote() : output(table)))
      : output(local);
  });
}

/**
 * Runs a prepared plan on `inMemoryExecutor`.
 * Subscription starts execution; unsubscription cancels it.
 */
export function executeInMemoryOnly(
  engine: Pick<DBEngine, 'dialect'>,
  plan: SharedInMemoryPlan,
  tables: ReadonlyMap<string, Table>,
  options: {
    parameters: readonly InMemoryLiteral[];
    kind?: DBQueryKind;
    lifetime?: DisposableStack | null;
  },
  inMemoryExecutor: InMemoryExecutor,
): Observable<Table> {
  return runAbortable((signal) =>
    runInMemoryPlan(engine, plan, tables, {
      kind: options.kind ?? 'panel',
      parameters: options.parameters,
      signal,
      execute: inMemoryExecutor,
      lifetime: options.lifetime ?? null,
    }),
  );
}
