import { SpanKind } from '@opentelemetry/api';
import type { Attributes } from '@opentelemetry/api';
import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import { isPromise } from '@noemata/std/is_promise.ts';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import {
  captureStatement,
  dbClientMetricAttributes,
  errorTypeOf,
  formatParameters,
  formatStatement,
  getMeter,
  METER_SCOPE_DB,
  METRIC_DB_IN_MEMORY_DURATION,
  METRIC_DB_QUERY_PLAN_COUNT,
  SECONDS_BUCKET_BOUNDARIES,
  withActiveSpan,
} from '@noemata/telemetry';
import { isAbortError } from '@noemata/std/abort.ts';
import {
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_EXECUTED_SQL,
  ATTR_NOEMATA_DB_EXTERNAL_TABLES,
  ATTR_NOEMATA_DB_FORMAT,
  ATTR_ERROR_TYPE,
  ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME,
  ATTR_NOEMATA_DB_IN_MEMORY_REFUSAL_REASON,
  ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON,
  ATTR_NOEMATA_DB_PARAMETERS,
  ATTR_NOEMATA_DB_PLAN,
  ATTR_NOEMATA_WORKER_MODE,
  type DBCacheState,
  type DBPlan,
} from '@noemata/telemetry/semconv';
import type { InMemoryLiteral, QueryPlanRemote } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { isASTError } from '@noemata/sql/ast/ast_error_codec.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { Table } from '@noemata/table/table.ts';
import { collectInputSources } from '@noemata/table/table_source.ts';
import { textParameters, type EnginePlan } from './engine_plan.ts';
import type { QueryExecutionOptions } from './query_options.ts';
import type { DBEngine } from './db_engine.ts';
import type { DBDriver } from './db_driver.ts';
import type { ExecutionRegions } from './execution_regions.ts';
import type { InMemoryEngine } from './in_memory_engine.ts';
import type { InMemoryExecution, InMemoryExecutor } from './in_memory_executor.ts';
import { inMemoryPlannerObserver } from './in_memory_planner_observer.ts';
import type { PlanExecution } from './plan_execution.ts';
import { InMemoryQueryProvenance } from './in_memory_query_provenance.ts';
import { isInMemoryRefusal, type InMemoryRunResult } from './in_memory_statement_program.ts';

const meter = getMeter(METER_SCOPE_DB);
const queryPlanCount = meter.counter(METRIC_DB_QUERY_PLAN_COUNT, {
  description: 'Planned statement executions, by where they ran',
});
const inMemoryDuration = meter.histogram(METRIC_DB_IN_MEMORY_DURATION, {
  description: 'Duration of a statement executed in memory',
  unit: 's',
  advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
});

/** A planned statement with the values and inline tables it runs over. */
export interface InMemoryCandidate {
  /** What the statement is for, which the plan metric is labelled by. */
  kind: DBQueryKind;
  /** Statement options, shared with remote execution. */
  options?: QueryExecutionOptions;
  /** The plan: its statement AST for the execution, and its SQL text for the readers that record it. */
  statement: EnginePlan;
  /** The value of each position of the statement for this execution (`QueryExecuteOptions.values`). */
  values: readonly unknown[];
  externalTables: ReadonlyMap<string, Table>;
}

/**
 * Gives the statement to the in-memory engine, which plans it and executes
 * a supported plan over the inline tables. A statement that reads a table
 * without an inline input is refused here, before the engine receives it,
 * because only the database holds that table. The engine receives the
 * statement AST that the plan opens for the execution (`EnginePlan.open`),
 * which the execution holds until it has its result: a kept statement, the
 * statement that the plan holds open, or a composition in a region of
 * `options.regions` when the plan closed it. The SQL text of the
 * statement is printed only for a reader that records it: the planner
 * observer, a recording span, and a reader of the result's provenance.
 * Returns the result computed in memory, or `undefined` (or a promise of
 * it, when a worker refused the statement) when the statement runs on the
 * database.
 */
export function tryInMemoryQuery(
  engine: Pick<DBEngine, 'dialect' | 'resolveQueryOptions'>,
  driver: Pick<DBDriver, 'bind'>,
  candidate: InMemoryCandidate,
  options: {
    signal: AbortSignal;
    engine: InMemoryEngine<unknown>;
    regions: ExecutionRegions;
    lifetime: DisposableStack | null;
    resultSize: ArenaResultSize | null;
  },
): Table | Promise<Table | undefined> | undefined {
  options.signal.throwIfAborted();
  const { statement, values, externalTables } = candidate;
  // A parity harness sets this to force every query through the engine,
  // so a run of the workflow suite with the planner off proves every
  // planner rule shipped agrees with ClickHouse on the same rows. Not a
  // production toggle — set only in test processes. Guarded on `process`
  // because this module also runs in the browser, where it is undefined.
  if (typeof process !== 'undefined' && process.env.NOEMATA_DISABLE_IN_MEMORY_PLANNER === '1') {
    return undefined;
  }
  const attributes = dbClientMetricAttributes({
    system: engine.dialect,
    operation: undefined,
    work: { kind: candidate.kind },
  });
  const countPlan = (plan: DBPlan): void => {
    queryPlanCount.add(1, { ...attributes, [ATTR_NOEMATA_DB_PLAN]: plan });
  };
  if (externalTables.size === 0) {
    nodeAccounting?.engine?.recordRoute(statement, 'no_inline_tables', null);
    countPlan('database');
    return undefined;
  }
  return withActiveSpan(
    'noemata.in_memory_query',
    {
      scope: '@noemata/frames',
      kind: SpanKind.INTERNAL,
      attributes: {
        [ATTR_NOEMATA_DB_FORMAT]: 'arrow',
        [ATTR_NOEMATA_DB_EXTERNAL_TABLES]: externalTables.size,
      },
    },
    (span): Table | Promise<Table | undefined> | undefined => {
      const decide = (plan: DBPlan): void => {
        span.setAttribute(ATTR_NOEMATA_DB_PLAN, plan);
        countPlan(plan);
      };
      const { inMemoryDialect: dialect } = engine.resolveQueryOptions(candidate.options ?? {});
      if (dialect === undefined) {
        nodeAccounting?.engine?.recordRoute(statement, 'settings', null);
        span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME, 'refused');
        span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON, 'query_settings');
        decide('unsupported');
        return undefined;
      }
      // A statement that reads a database table can only run there; one that
      // reads inline tables alone is refused for what it does with them.
      const databaseTables: string[] = [];
      for (const name of statement.tables) {
        if (!externalTables.has(name)) {
          databaseTables.push(name);
        }
      }
      const refuse = (remote: QueryPlanRemote): undefined => {
        nodeAccounting?.engine?.recordRoute(
          statement,
          databaseTables.length > 0 ? 'database_tables' : 'refused',
          null,
        );
        span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME, 'refused');
        span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_SKIP_REASON, remote.keyword);
        if (remote.refusals.length > 0) {
          span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_REFUSAL_REASON, remote.refusals.join(','));
        }
        decide(databaseTables.length > 0 ? 'database' : 'unsupported');
        inMemoryPlannerObserver.current?.({
          in_memory: 'refused',
          reason: remote.reason,
          sql: statement.text().sql,
          database_tables: databaseTables,
        });
        return undefined;
      };
      if (databaseTables.length > 0) {
        return refuse({
          keyword: 'not_external_table',
          reason: `table "${databaseTables[0]}" is not an external in-memory table`,
          refusals: [],
        });
      }
      // The execution holds the statement that the plan opens for it until
      // it has its result.
      let opened: PlanExecution | null = null;
      const release = (): void => opened?.[Symbol.dispose]();
      let execution: InMemoryExecution;
      try {
        opened = statement.open(options.regions);
        nodeAccounting?.engine?.recordRoute(statement, 'executed', null);
        execution = options.engine.execute(
          {
            ast: opened.ast(values),
            settings: dialect.inMemoryStatements.settings,
          },
          externalTables,
          { signal: options.signal, lifetime: options.lifetime, resultSize: options.resultSize },
        );
      } catch (error) {
        release();
        throw error;
      }
      // Binds the statement when the span or a reader of the provenance reads it.
      const provenance = new InMemoryQueryProvenance(driver, statement, values);
      const accept = (): void => {
        nodeAccounting?.engine?.recordRoute(statement, 'accepted', () => statement.text().sql);
        span.setAttribute(ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME, 'accepted');
        decide('in_memory');
        const observer = inMemoryPlannerObserver.current;
        if (observer !== null) {
          observer({ in_memory: 'accepted', sql: statement.text().sql });
        }
        span.setAttribute(ATTR_NOEMATA_WORKER_MODE, execution.mode);
        // The database identity, the statement, and a cache state marking it
        // served without a round-trip, so the debug panel's query list shows a
        // query answered locally.
        span.setAttribute(ATTR_DB_SYSTEM_NAME, engine.dialect);
        span.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory' satisfies DBCacheState);
        if (!span.isRecording()) {
          return;
        }
        const text = statement.text();
        const parameters = textParameters(text, values);
        const formatted = formatStatement(text.sql, parameters);
        if (formatted) {
          span.setAttribute(ATTR_DB_QUERY_TEXT, formatted);
          const executed = captureStatement(provenance.bound().readable, text.sql);
          if (executed !== undefined) {
            span.setAttribute(ATTR_NOEMATA_DB_EXECUTED_SQL, executed);
          }
          const recorded = formatParameters(parameters);
          if (recorded !== undefined) {
            span.setAttribute(ATTR_NOEMATA_DB_PARAMETERS, recorded);
          }
        }
      };
      // The engine's refusal, of its planner or its executor, runs the
      // statement in the database.
      let result: Table | Promise<Table | undefined> | undefined;
      nodeAccounting?.engine?.executing(statement);
      try {
        result = runTimed(execution, attributes, options.signal, {
          accept,
          // Provenance: the local statement and the input tables it ran
          // against. No transport, since nothing left the process.
          finish: (table) =>
            table.withSource({
              database: {
                query: provenance,
                inputs: collectInputSources(externalTables),
              },
            }),
          refuse,
        });
      } catch (error) {
        release();
        throw error;
      } finally {
        nodeAccounting?.engine?.executing(null);
      }
      if (isPromise(result)) {
        return (result as Promise<Table | undefined>).finally(release);
      }
      release();
      return result;
    },
  );
}

/**
 * Runs a prepared plan with `options.execute` and its runtime
 * parameters. The function records the same span and metrics as a
 * statement served in memory.
 */
export function runInMemoryPlan(
  engine: Pick<DBEngine, 'dialect'>,
  plan: SharedInMemoryPlan,
  tables: ReadonlyMap<string, Table>,
  options: {
    kind: DBQueryKind;
    signal: AbortSignal;
    execute: InMemoryExecutor;
    lifetime: DisposableStack | null;
    parameters: readonly InMemoryLiteral[];
  },
): Table | Promise<Table> {
  options.signal.throwIfAborted();
  const attributes = dbClientMetricAttributes({
    system: engine.dialect,
    operation: undefined,
    work: { kind: options.kind },
  });
  queryPlanCount.add(1, { ...attributes, [ATTR_NOEMATA_DB_PLAN]: 'in_memory' });
  return withActiveSpan(
    'noemata.in_memory_query',
    {
      scope: '@noemata/frames',
      kind: SpanKind.INTERNAL,
      attributes: {
        [ATTR_NOEMATA_DB_FORMAT]: 'arrow',
        [ATTR_NOEMATA_DB_EXTERNAL_TABLES]: tables.size,
        [ATTR_NOEMATA_DB_PLAN]: 'in_memory',
        [ATTR_NOEMATA_DB_IN_MEMORY_OUTCOME]: 'accepted',
      },
    },
    (span) => {
      const execution = options.execute(plan, tables, {
        signal: options.signal,
        lifetime: options.lifetime,
        parameters: options.parameters,
      });
      span.setAttribute(ATTR_NOEMATA_WORKER_MODE, execution.mode);
      return runTimed(execution, attributes, options.signal, BOUND_OUTCOME);
    },
  );
}

/** The outcome of a plan its builder bound, which the executor never refuses. */
const BOUND_OUTCOME = {
  accept: (): void => {},
  finish: (table: Table): Table => table,
  refuse: (remote: QueryPlanRemote): never => {
    throw new Error(`The executor refused a bound in-memory plan: ${remote.reason}`);
  },
};

/**
 * Runs `execution` and returns `finish` applied to its table, or `refuse`
 * applied to the executor's refusal. `accept` runs before `finish` and before
 * a failure of the executor is rethrown, since the executor accepted the plan
 * in both cases. An error of a statement that the engine could not read
 * (`isASTError`) is rethrown without `accept`: the statement was not
 * planned, on the calling thread or in a worker. Checks `signal` before
 * `finish`. Records the duration of an accepted execution under `attributes`
 * and its worker mode.
 */
function runTimed<R>(
  execution: InMemoryExecution,
  attributes: Attributes,
  signal: AbortSignal,
  outcome: {
    accept: () => void;
    finish: (table: Table) => Table;
    refuse: (remote: QueryPlanRemote) => R;
  },
): Table | R | Promise<Table | R> {
  const timing = inMemoryTiming(
    { ...attributes, [ATTR_NOEMATA_WORKER_MODE]: execution.mode },
    signal,
  );
  const settle = (result: InMemoryRunResult): Table | R => {
    if (isInMemoryRefusal(result)) {
      return outcome.refuse(result.refused);
    }
    outcome.accept();
    timing.succeeded();
    signal.throwIfAborted();
    return outcome.finish(result);
  };
  const fail = (error: unknown): never => {
    if (!isASTError(error)) {
      outcome.accept();
      timing.failed(error);
    }
    throw error;
  };
  let result: InMemoryRunResult | Promise<InMemoryRunResult>;
  try {
    result = execution.run();
  } catch (error) {
    return fail(error);
  }
  if (isPromise(result)) {
    return (result as Promise<InMemoryRunResult>).then(settle, fail);
  }
  return settle(result);
}

/**
 * Records one in-memory execution's duration when it settles. A cancelled
 * execution records nothing: its duration measures when the caller gave up.
 */
function inMemoryTiming(
  attributes: Attributes,
  signal: AbortSignal,
): { succeeded(): void; failed(error: unknown): void } {
  const startedAt = performance.now();
  const record = (extra: Attributes) => {
    inMemoryDuration.record((performance.now() - startedAt) / 1000, { ...attributes, ...extra });
  };
  return {
    succeeded: () => record({}),
    failed: (error) => {
      if (signal.aborted || isAbortError(error)) {
        return;
      }
      record({ [ATTR_ERROR_TYPE]: errorTypeOf(error) });
    },
  };
}
