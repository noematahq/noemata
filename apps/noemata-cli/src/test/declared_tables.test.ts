import { beforeEach, expect, it, vi } from 'vitest';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import type { ResourceSQL } from '@noemata/clickhouse/shared/db/resources/resource_sql.ts';
import {
  planDeclaredTables,
  type DeclaredTablesPlan,
} from '@noemata/clickhouse/shared/db/tables/table_plan.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { ProjectDB, type ProjectConnection } from '../project/db/project_db.ts';
import {
  compareDeclaredTables,
  formatDeclaredTables,
  NO_DECLARED_TABLES,
} from './declared_tables.ts';

vi.mock(import('@noemata/clickhouse/shared/db/tables/table_plan.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  planDeclaredTables: vi.fn(),
}));
beforeEach(() => vi.clearAllMocks());

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

const TABLES = '@frames/spans/tables.resources.json';

/** The statements of the connection, which the mocked plan never sends. */
const RESOURCES: ResourceSQL = { query: async () => [], command: async () => {} };

/** A plan that changes nothing and reports nothing. */
const NO_CHANGES: DeclaredTablesPlan = {
  tables: [],
  pending: { entries: new Map(), tables: [] },
  refusals: [],
  notices: [],
  releases: [],
  adoptions: [],
};

/** A checkout whose resources file holds `resources`. */
async function checkout(resources: ResourcesFileDefinition['resources']): Promise<FrameStore> {
  const fixture = await createFrameFixture({
    '@frames/spans/index.frame.json': { view: { tables: {} } },
    [TABLES]: { resources },
  });
  return fixture.store({ resources: resourceChecksOf(clickhouseSQLDriver, 'noemata') });
}

/** A project database whose `connect` returns a connection to the database `telemetry`. */
function projectDB(): { db: ProjectDB; connect: ReturnType<typeof vi.spyOn> } {
  const db = new ProjectDB(
    {
      name: 'project',
      dir: '/project',
      config: { fs: { local: {} } },
      local: {},
      worktreeName: null,
    },
    SILENT_LOGGER,
  );
  const connect = vi.spyOn(db, 'connect').mockResolvedValue({
    connection: { resources: RESOURCES },
    database: 'telemetry',
    deployment: 'noemata_wt_test',
  } as ProjectConnection);
  return { db, connect };
}

const SPANS: ResourcesFileDefinition['resources'] = {
  otel_spans: {
    enabled: true,
    table: {
      managed: true,
      columns: { Name: { type: 'String' } },
      engine: { merge_tree: {} },
      order_by: ['Name'],
    },
  },
  otel_links: {
    enabled: false,
    table: { managed: false, columns: { Name: { type: 'String' } } },
  },
};

it('opens no connection for a checkout without an enabled table entry', async () => {
  const { db, connect } = projectDB();
  const store = await checkout({ otel_links: SPANS.otel_links! });
  expect(await compareDeclaredTables(db, store, signal)).toBe(NO_DECLARED_TABLES);
  expect(connect).not.toHaveBeenCalled();
  expect(planDeclaredTables).not.toHaveBeenCalled();
});

it('compares the enabled table entries with the database of the project', async () => {
  const { db, connect } = projectDB();
  const store = await checkout(SPANS);
  const plan: DeclaredTablesPlan = {
    ...NO_CHANGES,
    notices: [
      {
        resource: `${TABLES}#otel_spans`,
        table: 'telemetry.otel_spans',
        message: 'The table has the column "Extra", which the entry does not declare.',
      },
    ],
    pending: {
      entries: new Map([[`${TABLES}#otel_spans`, { created: {} }]]),
      tables: [{ table: 'telemetry.otel_spans', pending: { created: {} } }],
    },
  };
  vi.mocked(planDeclaredTables).mockResolvedValue(plan);

  expect(await compareDeclaredTables(db, store, signal)).toEqual({
    notices: plan.notices,
    adoptions: plan.adoptions,
    pending: plan.pending,
  });
  // The comparison takes no lock, so the connection needs no coordination.
  const [options] = connect.mock.calls[0]!;
  expect(await options.coordination()).toBe('none');
  const [planned] = vi.mocked(planDeclaredTables).mock.calls[0]!;
  expect({
    ...planned,
    declarations: planned.declarations.map(({ resource }) => resource),
  }).toEqual({
    sql: RESOURCES,
    declarations: [`${TABLES}#otel_spans`],
    deployment: 'noemata_wt_test',
    database: 'telemetry',
    signal,
  });
});

it('throws the error that publication reports for a refused entry', async () => {
  const { db } = projectDB();
  const store = await checkout(SPANS);
  vi.mocked(planDeclaredTables).mockResolvedValue({
    ...NO_CHANGES,
    refusals: [
      {
        resource: `${TABLES}#otel_spans`,
        table: 'telemetry.otel_spans',
        reason: 'The deployment "other" owns the table.',
        ownership: { owner: 'other' },
      },
    ],
  });
  await expect(compareDeclaredTables(db, store, signal)).rejects.toMatchObject({
    name: 'TableOwnershipError',
    message: `The declared resources cannot be installed: ${TABLES}#otel_spans on telemetry.otel_spans: The deployment "other" owns the table.`,
  });
});

it('formats a line per notice, per adoption, and per pending table', () => {
  expect(
    formatDeclaredTables({
      notices: [
        {
          resource: `${TABLES}#otel_audit`,
          table: 'telemetry.otel_audit',
          message: 'The table does not exist.',
        },
      ],
      adoptions: [
        {
          table: 'telemetry.otel_events',
          resource: `${TABLES}#otel_events`,
          replacedComment: null,
        },
      ],
      pending: {
        entries: new Map(),
        tables: [
          { table: 'telemetry.otel_links', pending: { created: {} } },
          {
            table: 'telemetry.otel_spans',
            pending: {
              added: { columns: new Map([['Attempts', { type: 'UInt32', default: null }]]) },
            },
          },
          {
            table: 'telemetry.otel_logs',
            pending: {
              added: {
                columns: new Map([
                  ['Kind', { type: 'LowCardinality(String)', default: "'internal'" }],
                  ['Note', { type: 'Nullable(String)', default: null }],
                ]),
              },
            },
          },
        ],
      },
    }),
  ).toEqual([
    'telemetry.otel_audit (@frames/spans/tables.resources.json#otel_audit): The table does not exist.',
    'telemetry.otel_events: the table has no owner. `noemata publish` adopts it after confirmation or with `--adopt-tables`.',
    'telemetry.otel_links: the table does not exist, and the next publication creates it. Queries read it as a table without rows.',
    'telemetry.otel_spans: the next publication adds 1 column to the table. Queries read "Attempts" as the default value of `UInt32`.',
    'telemetry.otel_logs: the next publication adds 2 columns to the table. Queries read "Kind" as its default `\'internal\'`, "Note" as the default value of `Nullable(String)`.',
  ]);
});
