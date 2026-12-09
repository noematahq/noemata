import { describe, expect, it, vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { buildView, tableBinding } from '../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import {
  NARROWS_EVERY_COLUMN,
  TEST_COMPILER_DRIVER,
  unroutedInstance,
} from '../testing/compile_view.ts';
import { createViewMetadata } from './create_view_metadata.ts';
import type { DBEngine } from './db_engine.ts';
import type { ViewChecks } from './db_view_metadata.ts';
import { ViewCompiler } from './view_compiler.ts';
import { createTableColumnProbe } from './table_column_probe.ts';

const logger = new ServerLoggerProvider().get();
const signal = new AbortController().signal;

/** The connection-free half of a driver over the test dialect; `describe` returns the statement itself. */
const driver = {
  ...TEST_COMPILER_DRIVER,
  lookups: {
    tableColumns: async () => new Map<string, ReadonlySet<string>>(),
    cumulativeSamples: () => [],
    cumulativeCheck: (statement: { sql: string; parameters?: Record<string, unknown> }) =>
      statement,
    describe: (statement: { sql: string; parameters?: Record<string, unknown> }) => statement,
    text: (column: ReturnType<typeof q.uncached.ident>) => column,
    matches: (
      text: ReturnType<typeof q.uncached.ident>,
      value: ReturnType<typeof q.uncached.ident>,
    ) => q.uncached.binary(text, { equal: {} }, value),
    isTableNotFound: () => false,
    completion: () => ({
      classify: () => {
        throw new Error('completes nothing');
      },
      complete: async () => {
        throw new Error('completes nothing');
      },
    }),
  },
};

/** The physical column lookup of a driver: the column names of each of `tables`. */
type TableColumnsLookup = (tables: readonly string[]) => Promise<Map<string, ReadonlySet<string>>>;

/**
 * The metadata of `view` over an engine that answers every statement with
 * `query`, and over a driver whose physical column lookup is `tableColumns`.
 */
function metadataOver(
  view: ParameterizedViewNode,
  query: DBEngine['query'],
  tableColumns: TableColumnsLookup = driver.lookups.tableColumns,
) {
  const lookupDriver = { ...driver, lookups: { ...driver.lookups, tableColumns } };
  const engine = { query } as DBEngine;
  const compiler = new ViewCompiler(lookupDriver, NARROWS_EVERY_COLUMN);
  return createViewMetadata({
    engine,
    driver: lookupDriver,
    compiler,
    instance: unroutedInstance(view),
    logger,
    tableColumns: createTableColumnProbe(lookupDriver, query),
  });
}

describe('createViewMetadata over a declared table', () => {
  const DECLARED = { Timestamp: 'DateTime64(9)', Body: 'String' };
  const view = buildView({
    tables: {
      logs: tableBinding({ table: 'otel_logs', declaredColumns: DECLARED }),
      sized: tableBinding({
        table: 'otel_logs',
        declaredColumns: DECLARED,
        scalars: { Size: 'length(Body)' },
      }),
      traces: tableBinding({ table: 'otel_traces' }),
    },
  });

  /** The metadata of {@link view} over a database fake, with the lookups the fake received. */
  function recorded() {
    /** The tables of each `tableColumns` lookup. */
    const lookups: string[][] = [];
    /** The SQL of each statement the engine ran. The test driver's `describe` returns the statement it is given. */
    const statements: string[] = [];
    const query = (async (statement: { sql: string }) => {
      statements.push(statement.sql);
      // The catalog has columns that the declaration of `otel_logs` does not list.
      return [
        { name: 'Timestamp', type: 'DateTime64(9)' },
        { name: 'Body', type: 'String' },
        { name: 'TraceId', type: 'String' },
        { name: 'Size', type: 'UInt64' },
      ];
    }) as unknown as DBEngine['query'];
    const metadata = metadataOver(view, query, async (tables) => {
      lookups.push([...tables]);
      return new Map(tables.map((table) => [table, new Set(['TraceId', 'Timestamp'])]));
    });
    return { metadata, lookups, statements };
  }

  it('answers the column names of a declared table from its declaration, with no lookup', async () => {
    const { metadata, lookups, statements } = recorded();
    const names = async (table: string) => [...(await metadata.columnNames(table, { signal }))];
    expect({
      logs: await names('logs'),
      sized: await names('sized'),
      traces: await names('traces'),
      lookups,
      statements,
    }).toEqual({
      logs: ['Timestamp', 'Body'],
      sized: ['Timestamp', 'Body', 'Size'],
      traces: ['TraceId', 'Timestamp'],
      // The one lookup is for the table without a declaration.
      lookups: [['otel_traces']],
      statements: [],
    });
  });

  it('answers the columns and types of a declared table from its declaration, and asks the database for the types of its row scalars', async () => {
    const { metadata, lookups, statements } = recorded();
    const columns = (table: string) => metadata.columns({ field: '', tables: [table], signal });
    expect({
      logs: await columns('logs'),
      sized: await columns('sized'),
      lookups,
      statements,
    }).toEqual({
      logs: [
        { name: 'Body', type: 'String' },
        { name: 'Timestamp', type: 'DateTime64(9)' },
      ],
      sized: [
        { name: 'Body', type: 'String' },
        { name: 'Size', type: 'UInt64' },
        { name: 'Timestamp', type: 'DateTime64(9)' },
      ],
      lookups: [],
      // One statement, for the type of `Size`. It selects the declared columns by name.
      statements: ['SELECT Timestamp, Body, length(Body) AS Size FROM otel_logs'],
    });
  });
});

describe('createViewMetadata.check', () => {
  it('drops a failed check from the run map so the next route sends it again', async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error('timed out'))
      .mockResolvedValue([]) as unknown as DBEngine['query'];
    const checks: ViewChecks = new Map();
    const view = buildView({ tables: { logs: tableBinding({ table: 'otel_logs' }) } });

    await expect(metadataOver(view, query).check('logs', { signal, checks })).rejects.toThrow(
      'timed out',
    );
    expect(checks.size).toBe(0);
    await metadataOver(view, query).check('logs', { signal, checks });
    expect(query).toHaveBeenCalledTimes(2);
    expect(checks.size).toBe(1);
  });

  it('sends one statement per distinct schema statement across the views sharing a run map', async () => {
    const query = vi.fn(async () => []) as unknown as DBEngine['query'];
    const checks: ViewChecks = new Map();
    // Two frames over one table: the second declares a binding the table's
    // schema never reads, so its statement is the first's.
    const first = buildView({ tables: { logs: tableBinding({ table: 'otel_logs' }) } });
    const second = buildView({
      tables: { logs: tableBinding({ table: 'otel_logs' }) },
      bindings: { Unrelated: { scalar: { expression: '1', title: 'Unrelated' } } },
    });

    await metadataOver(first, query).check('logs', { signal, checks });
    await metadataOver(second, query).check('logs', { signal, checks });

    expect(query).toHaveBeenCalledTimes(1);
    expect(checks.size).toBe(1);
  });

  it('keys a statement on the values it binds, so a different route param is a different check', async () => {
    const query = vi.fn(async () => []) as unknown as DBEngine['query'];
    const checks: ViewChecks = new Map();
    // A scalar in the table's projection reads the route param, so the
    // statement binds it; the table's WHERE, which the schema never sends,
    // would not.
    const scoped = (service: string) =>
      buildView({
        tables: {
          spans: tableBinding({
            table: 'otel_traces',
            scalars: { IsThis: 'ServiceName = {ServiceName:String}' },
          }),
        },
        bindings: { ServiceName: { param: { value: service } } },
      });

    await metadataOver(scoped('web'), query).check('spans', { signal, checks });
    await metadataOver(scoped('web'), query).check('spans', { signal, checks });
    await metadataOver(scoped('api'), query).check('spans', { signal, checks });

    expect(query).toHaveBeenCalledTimes(2);
  });

  it('sends every check when no run map is given', async () => {
    const query = vi.fn(async () => []) as unknown as DBEngine['query'];
    const view = buildView({ tables: { logs: tableBinding({ table: 'otel_logs' }) } });
    await metadataOver(view, query).check('logs', { signal });
    await metadataOver(view, query).check('logs', { signal });
    expect(query).toHaveBeenCalledTimes(2);
  });
});
