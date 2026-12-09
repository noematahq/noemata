import { describe, expect, it } from 'vitest';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type { Logger } from '@noemata/telemetry/logger';
import {
  NARROWS_EVERY_COLUMN,
  unroutedInstance,
} from '@noemata/frames/shared/testing/compile_view.ts';
import { createViewMetadata } from '@noemata/frames/shared/db/create_view_metadata.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import {
  createTableColumnProbe,
  type TableColumnProbe,
} from '@noemata/frames/shared/db/table_column_probe.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { createClickHouseLookups } from './clickhouse_lookups.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const logger = new ServerLoggerProvider().get();

/** The ClickHouse SQL driver with a catalog that answers nothing, so no test reaches `system.completions`. */
const driver = {
  ...clickhouseSQLDriver,
  lookups: createClickHouseLookups({ catalog: { getEntries: async () => [] } }),
};

/**
 * A logger that captures `warn` instead of printing it, so a test can assert
 * the diagnostic without the passing run emitting console noise. Other levels
 * fall through to the real logger — nothing under test uses them.
 */
function createCapturingLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  const capturing: Logger = {
    ...logger,
    warn: (first: unknown, second?: unknown) => {
      warnings.push(typeof first === 'string' ? first : String(second ?? ''));
    },
    child: () => capturing,
  };
  return { logger: capturing, warnings };
}

interface FakeEngineRequest {
  sql: string;
  parameters?: Record<string, unknown>;
}

interface FakeSchemas {
  /** Columns each physical table DESCRIBEs as. An unlisted table has none. */
  columns?: Record<string, string[]>;
  /** Physical tables whose DESCRIBE rejects, standing in for an unreadable schema. */
  unreadable?: string[];
}

/**
 * Build an autocomplete over a fake engine that records the SQL it would run
 * (returning no rows) instead of hitting a database — so a test can assert
 * which lookups actually fire a query. {@link FakeSchemas} answers the schema
 * DESCRIBEs the value path issues to decide its table fan-out.
 */
async function makeAutocomplete(view: ViewDefinition, schemas: FakeSchemas = {}) {
  const { columns = {}, unreadable = [] } = schemas;
  const document = documentFromDefinition(
    frameDocumentKind,
    { view },
    { path: '@frames/test.frame.json' },
  );
  const compiled = await new FrameViews(async (name) => {
    throw new Error(`unexpected resolve ${name}`);
  }, clickhouseViewDialect).view(document);
  const queries: string[] = [];
  const queriedTables: string[] = [];
  const describeOptions: QueryOptions[] = [];
  const queryOptions: QueryOptions[] = [];
  const engine = {
    query: async (request: FakeEngineRequest | string, options: QueryOptions) => {
      if (typeof request === 'string') {
        throw new Error(`fake engine expected a fragment, got raw SQL: ${request}`);
      }
      // A statement names the view table it reads (each alias here shares its
      // physical table's name).
      const table = Object.keys(view.tables).find((name) =>
        new RegExp(`\\b${name}\\b`).test(request.sql),
      );
      if (typeof table !== 'string') {
        throw new Error(`fake engine could not tell the table of: ${request.sql}`);
      }
      if (request.sql.startsWith('DESCRIBE ')) {
        describeOptions.push(options);
        if (unreadable.includes(table)) {
          throw new Error(`DESCRIBE failed for ${table}`);
        }
        return (columns[table] ?? []).map((name) => ({ name, type: 'String' }));
      }
      queries.push(request.sql);
      queriedTables.push(table);
      queryOptions.push(options);
      return [];
    },
  } as unknown as DBEngine;
  const parameterized = compiled.parameterize(UNSCOPED);
  const { logger: capturing, warnings } = createCapturingLogger();
  const autocomplete = createViewMetadata({
    engine,
    driver,
    compiler: new ViewCompiler(
      { ...driver, deployment: 'noemata', clusterName: () => 'default' },
      NARROWS_EVERY_COLUMN,
    ),
    instance: unroutedInstance(parameterized),
    logger: capturing,
    tableColumns: createTableColumnProbe(driver, engine.query),
  });
  return { autocomplete, queries, queriedTables, describeOptions, queryOptions, warnings };
}

const MAP_VIEW: ViewDefinition = {
  tables: {
    spans: {
      table: {
        timestamp: 'Timestamp',
        with: { K8sPodName: "ResourceAttributes['k8s.pod.name']" },
      },
    },
  },
};

// The probe reads the physical table alone, so the fake lists no columns here:
// `K8sPodName` is a view scalar and the adapter folds it in from the compiler.
const MAP_SCHEMA: FakeSchemas = { columns: { spans: [] } };

describe('createViewMetadata over ClickHouse value expansion', () => {
  const signal = new AbortController().signal;

  // `searchableFields` is currently a pass-through (its gate is deferred — see
  // the function's JSDoc), so substring expansion runs for every field,
  // including Map-backed view scalars like `K8sPodName`.
  it('expands a Map-backed scalar field (gate deferred)', async () => {
    const { autocomplete, queries } = await makeAutocomplete(MAP_VIEW, MAP_SCHEMA);
    await autocomplete.values({
      fields: ['K8sPodName'],
      value: 'shipp',
      match: 'substring',
      signal,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('positionCaseInsensitiveUTF8');
  });

  it('runs prefix-mode completion (the SQL-editor path) too', async () => {
    const { autocomplete, queries } = await makeAutocomplete(MAP_VIEW, MAP_SCHEMA);
    await autocomplete.values({
      fields: ['K8sPodName'],
      value: 'shipp',
      match: 'prefix',
      signal,
    });
    expect(queries).toHaveLength(1);
  });

  it('probes and looks up with every column, and the probe rejects on timeout', async () => {
    // `SELECT *` hides MATERIALIZED/ALIAS columns, so without `allColumns` on
    // the probe a real column reads as absent; without it on the lookup, a
    // column the probe admitted fails with UNKNOWN_IDENTIFIER on the view CTE's
    // own `*`.
    const { autocomplete, describeOptions, queryOptions } = await makeAutocomplete(
      MAP_VIEW,
      MAP_SCHEMA,
    );
    await autocomplete.values({ field: 'K8sPodName', value: '', signal });
    expect(describeOptions[0]).toMatchObject({ allColumns: true });
    expect(queryOptions[0]).toMatchObject({ allColumns: true });
    // A partial answer from the probe would return a truncated column list as
    // a success, which reads as "the table lacks the field" and gets cached.
    expect(describeOptions[0]?.timeout).toMatchObject({ onTimeout: 'reject' });
  });
});

const TWO_TABLE_VIEW: ViewDefinition = {
  tables: {
    metrics: {
      table: {
        timestamp: 'TimeUnix',
        with: { Effort: "Attributes['effort']", Model: "Attributes['model']" },
      },
    },
    spans: {
      table: {
        timestamp: 'Timestamp',
        with: { Model: "SpanAttributes['model']" },
      },
    },
  },
};

// Neither table has a physical column of its own here — every field below is a
// view scalar, which is what makes the fan-out tests about scalar membership.
const TWO_TABLE_SCHEMA: FakeSchemas = { columns: { metrics: [], spans: [] } };

describe('createViewMetadata over ClickHouse table fan-out', () => {
  const signal = new AbortController().signal;

  it('queries only the tables that define the field as a scalar', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(
      TWO_TABLE_VIEW,
      TWO_TABLE_SCHEMA,
    );
    await autocomplete.values({ field: 'Effort', value: '', signal });
    expect(queriedTables).toEqual(['metrics']);
  });

  it('fans out to every table defining a shared scalar', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(
      TWO_TABLE_VIEW,
      TWO_TABLE_SCHEMA,
    );
    await autocomplete.values({ field: 'Model', value: '', signal });
    expect(queriedTables.sort()).toEqual(['metrics', 'spans']);
  });

  it('fans out to every table whose schema has the physical column', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(TWO_TABLE_VIEW, {
      columns: { metrics: ['ServiceName'], spans: ['ServiceName'] },
    });
    await autocomplete.values({ field: 'ServiceName', value: '', signal });
    expect(queriedTables.sort()).toEqual(['metrics', 'spans']);
  });

  // The `system.parts` case: a combined view's storage table has no
  // `ServiceName`, and querying it anyway throws `UNKNOWN_IDENTIFIER`.
  it('skips a table whose schema lacks a physical column no table binds as a scalar', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(TWO_TABLE_VIEW, {
      columns: { spans: ['ServiceName'] },
    });
    await autocomplete.values({ field: 'ServiceName', value: '', signal });
    expect(queriedTables).toEqual(['spans']);
  });

  it('returns empty without querying when no table carries the field', async () => {
    const { autocomplete, queries } = await makeAutocomplete(TWO_TABLE_VIEW, TWO_TABLE_SCHEMA);
    await expect(autocomplete.values({ field: 'ServiceName', value: '', signal })).resolves.toEqual(
      [],
    );
    expect(queries).toHaveLength(0);
  });

  // An unreadable schema must not ride along with a table that definitively
  // carries the field: its UNKNOWN_IDENTIFIER is fatal in `runPerTable` and
  // would discard the carrier's rows.
  it('drops an unreadable table when another definitively carries the field', async () => {
    const { autocomplete, queriedTables, warnings } = await makeAutocomplete(TWO_TABLE_VIEW, {
      columns: { spans: ['ServiceName'] },
      unreadable: ['metrics'],
    });
    await autocomplete.values({ field: 'ServiceName', value: '', signal });
    expect(queriedTables).toEqual(['spans']);
    expect(warnings).toEqual(['[autocomplete] Unreadable schema for table "metrics"']);
  });

  it('falls back to the unreadable tables when none is a known carrier', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(TWO_TABLE_VIEW, {
      unreadable: ['metrics', 'spans'],
    });
    await autocomplete.values({ field: 'ServiceName', value: '', signal });
    expect(queriedTables.sort()).toEqual(['metrics', 'spans']);
  });

  it('returns empty without querying when the scoped table lacks the field', async () => {
    const { autocomplete, queries } = await makeAutocomplete(TWO_TABLE_VIEW, TWO_TABLE_SCHEMA);
    const rows = await autocomplete.values({
      field: 'Effort',
      value: '',
      tables: ['spans'],
      signal,
    });
    expect(rows).toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it('restricts tuple lookups to tables carrying every scalar field', async () => {
    const { autocomplete, queriedTables } = await makeAutocomplete(
      TWO_TABLE_VIEW,
      TWO_TABLE_SCHEMA,
    );
    await autocomplete.values({ fields: ['Effort', 'Model'], value: '', signal });
    expect(queriedTables).toEqual(['metrics']);
  });
});

/**
 * Three aliases over two physical tables, one of them carrying a view scalar —
 * the shape the per-physical-table probe exists for.
 */
const SCHEMA_VIEW: ViewDefinition = {
  tables: {
    spans: {
      table: {
        from: 'otel_traces',
        timestamp: 'Timestamp',
        with: { ServiceName: "ResourceAttributes['service.name']" },
      },
    },
    errors: { table: { from: 'otel_traces', timestamp: 'Timestamp' } },
    logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } },
  },
};

/**
 * An autocomplete whose DESCRIBE returns canned columns and records the SQL it
 * ran, so a test can observe both the probe cache and which of the two
 * DESCRIBE shapes a lookup chose.
 */
async function makeSchemaAutocomplete(
  options: {
    columns?: Array<{ name: string; type: string }>;
    tableColumns?: TableColumnProbe;
    view?: ViewDefinition;
  } = {},
) {
  const columns = options.columns ?? [{ name: 'SpanId', type: 'String' }];
  const document = documentFromDefinition(
    frameDocumentKind,
    { view: options.view ?? SCHEMA_VIEW },
    { path: '@frames/test.frame.json' },
  );
  const compiled = await new FrameViews(async (name) => {
    throw new Error(`unexpected resolve ${name}`);
  }, clickhouseViewDialect).view(document);
  const describes: string[] = [];
  let fail = false;
  const engine = {
    query: async (request: FakeEngineRequest) => {
      describes.push(request.sql);
      if (request.sql.includes('FROM system.columns')) {
        if (fail) {
          return [];
        }
        return Object.entries(request.parameters ?? {})
          .filter(([key]) => key.startsWith('table_'))
          .flatMap(([key, table]) =>
            columns.map((column) => ({
              ...column,
              table,
              database: request.parameters?.[key.replace('table_', 'database_')] ?? 'default',
              current: 'default',
            })),
          );
      }
      if (fail) {
        throw new Error('DESCRIBE failed');
      }
      return columns;
    },
  } as unknown as DBEngine;
  const parameterized = compiled.parameterize(UNSCOPED);
  const autocomplete = createViewMetadata({
    engine,
    driver,
    compiler: new ViewCompiler(
      { ...driver, deployment: 'noemata', clusterName: () => 'default' },
      NARROWS_EVERY_COLUMN,
    ),
    instance: unroutedInstance(parameterized),
    logger,
    tableColumns: options.tableColumns ?? createTableColumnProbe(driver, engine.query),
  });
  return {
    autocomplete,
    engine,
    describes,
    failNext(value: boolean) {
      fail = value;
    },
  };
}

describe('createViewMetadata over ClickHouse columnNames/check', () => {
  const never = new AbortController().signal;

  it('unions the physical columns with the names the view projects', async () => {
    const { autocomplete } = await makeSchemaAutocomplete({
      columns: [
        { name: 'SpanId', type: 'String' },
        { name: 'ResourceAttributes', type: 'Map(String, String)' },
      ],
    });

    await expect(autocomplete.columnNames('spans', { signal: never })).resolves.toEqual(
      new Set(['SpanId', 'ResourceAttributes', 'ServiceName']),
    );
    // Same table, no scalar of its own — so the view adds nothing.
    await expect(autocomplete.columnNames('errors', { signal: never })).resolves.toEqual(
      new Set(['SpanId', 'ResourceAttributes']),
    );
  });

  it('resolves an authored metric selector from one catalog read', async () => {
    const harness = await makeSchemaAutocomplete({
      view: {
        tables: {
          metrics: {
            table: {
              from: {
                query: {
                  from: 'system.metric_log',
                  select: ['hostname', 'event_time', "COLUMNS('^(ProfileEvent_|CurrentMetric_)')"],
                },
              },
            },
          },
        },
      },
      columns: [
        'hostname',
        'event_time',
        'ProfileEvent_Read',
        'CurrentMetric_Memory',
        'ignored',
      ].map((name) => ({ name, type: 'String' })),
    });
    const names = await harness.autocomplete.columnNames('metrics', { signal: never });
    expect([...names]).toEqual([
      'hostname',
      'event_time',
      'ProfileEvent_Read',
      'CurrentMetric_Memory',
    ]);
    expect(harness.describes).toEqual([expect.stringContaining('FROM system.columns')]);
  });

  it('probes the physical table, not the alias, and only its own columns', async () => {
    const harness = await makeSchemaAutocomplete();

    await harness.autocomplete.columnNames('spans', { signal: never });

    expect(harness.describes).toEqual([expect.stringContaining('FROM system.columns')]);
  });

  it('probes once per physical table, however many aliases read it', async () => {
    const harness = await makeSchemaAutocomplete();

    await harness.autocomplete.columnNames('spans', { signal: never });
    await harness.autocomplete.columnNames('errors', { signal: never });
    await harness.autocomplete.columnNames('logs', { signal: never });

    expect(harness.describes).toHaveLength(2);
  });

  it('coalesces concurrent callers onto one in-flight probe', async () => {
    const harness = await makeSchemaAutocomplete();

    await Promise.all([
      harness.autocomplete.columnNames('spans', { signal: never }),
      harness.autocomplete.columnNames('errors', { signal: never }),
      harness.autocomplete.columnNames('spans', { signal: never }),
    ]);

    expect(harness.describes).toHaveLength(1);
  });

  it('shares one probe across every adapter built on the same engine', async () => {
    // What makes a second frame over the same tables free: the answer is a
    // property of the table, so it does not belong to one view's adapter.
    const first = await makeSchemaAutocomplete();
    const probe = createTableColumnProbe(driver, first.engine.query);
    const a = await makeSchemaAutocomplete({ tableColumns: probe });
    const b = await makeSchemaAutocomplete({ tableColumns: probe });

    await a.autocomplete.columnNames('spans', { signal: never });
    await b.autocomplete.columnNames('spans', { signal: never });

    // The probe runs on `first`'s engine, so that is where the query lands.
    expect(first.describes).toHaveLength(1);
    expect([...a.describes, ...b.describes]).toEqual([]);
  });

  it('describes a table once for column completion, however many keystrokes ask', async () => {
    const harness = await makeSchemaAutocomplete();

    await harness.autocomplete.columns({ field: '', tables: ['spans'], signal: never });
    await harness.autocomplete.columns({ field: 'Se', tables: ['spans'], signal: never });
    await harness.autocomplete.columns({ field: 'Ser', tables: ['spans'], signal: never });

    expect(harness.describes).toHaveLength(1);
  });

  it('coalesces concurrent column lookups onto one in-flight DESCRIBE', async () => {
    const harness = await makeSchemaAutocomplete();

    await Promise.all([
      harness.autocomplete.columns({ field: '', tables: ['spans'], signal: never }),
      harness.autocomplete.columns({ field: '', tables: ['spans'], signal: never }),
    ]);

    expect(harness.describes).toHaveLength(1);
  });

  it('an aborted column lookup leaves the cached DESCRIBE intact', async () => {
    const harness = await makeSchemaAutocomplete();
    const abandoned = new AbortController();

    const giveUp = harness.autocomplete.columns({
      field: '',
      tables: ['spans'],
      signal: abandoned.signal,
    });
    const stays = harness.autocomplete.columns({ field: '', tables: ['spans'], signal: never });
    abandoned.abort();

    await expect(giveUp).rejects.toBeDefined();
    await expect(stays).resolves.toBeDefined();
    expect(harness.describes).toHaveLength(1);
  });

  it('keeps the column probe off the completion DESCRIBE', async () => {
    // They look like one lookup but aren't: the probe runs with
    // `allColumns`, refuses to truncate, and reads only the
    // physical table, because it decides whether a table carries a field.
    // Column completion must see exactly what the user's query will, scalars
    // and types included.
    const harness = await makeSchemaAutocomplete();

    await harness.autocomplete.columns({ field: '', tables: ['spans'], signal: never });
    await harness.autocomplete.columnNames('spans', { signal: never });

    expect(harness.describes).toEqual([
      expect.stringContaining("ResourceAttributes['service.name'] AS ServiceName"),
      expect.stringContaining('FROM system.columns'),
    ]);
  });

  it("a caller's abort rejects only that caller, leaving the shared entry intact", async () => {
    const harness = await makeSchemaAutocomplete();
    const abandoned = new AbortController();

    const giveUp = harness.autocomplete.columnNames('spans', { signal: abandoned.signal });
    const stays = harness.autocomplete.columnNames('spans', { signal: never });
    abandoned.abort();

    await expect(giveUp).rejects.toBeDefined();
    await expect(stays).resolves.toBeInstanceOf(Set);
    expect(harness.describes).toHaveLength(1);
  });

  it('does not cache a failed lookup, so the next caller retries', async () => {
    const harness = await makeSchemaAutocomplete();
    harness.failNext(true);

    await expect(harness.autocomplete.columnNames('spans', { signal: never })).rejects.toThrow(
      'DESCRIBE failed',
    );

    harness.failNext(false);
    await expect(
      harness.autocomplete.columnNames('spans', { signal: never }),
    ).resolves.toBeInstanceOf(Set);
    expect(harness.describes).toHaveLength(3);
  });

  it('checkTable resolves the whole projection, uncached, and surfaces its failure', async () => {
    const harness = await makeSchemaAutocomplete();

    await harness.autocomplete.check('spans', { signal: never });
    await harness.autocomplete.check('spans', { signal: never });

    // Uncached by design: a validation run must ask the backend every time.
    expect(harness.describes).toEqual([
      expect.stringContaining("ResourceAttributes['service.name'] AS ServiceName"),
      expect.stringContaining("ResourceAttributes['service.name'] AS ServiceName"),
    ]);

    harness.failNext(true);
    await expect(harness.autocomplete.check('spans', { signal: never })).rejects.toThrow(
      'DESCRIBE failed',
    );
  });
});
