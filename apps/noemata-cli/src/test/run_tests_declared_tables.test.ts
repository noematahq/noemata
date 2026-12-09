import { beforeEach, expect, it, vi } from 'vitest';
import * as clack from '@clack/prompts';
import { gracefulExit } from 'exit-hook';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { UnsupportedResourcesError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { Table } from '@noemata/table/table.ts';
import { SILENT_LOGGER, type Logger } from '@noemata/telemetry/logger';
import type { ProjectDB } from '../project/db/project_db.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { defaultTestConfiguration } from './configuration.ts';
import { compareDeclaredTables, type DeclaredTableComparison } from './declared_tables.ts';
import { runTests } from './run_tests.ts';

const spinner = vi.hoisted(() => ({
  start: vi.fn(),
  message: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({
  log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), message: vi.fn() },
  outro: vi.fn(),
  spinner: () => spinner,
}));
vi.mock('exit-hook', () => ({ gracefulExit: vi.fn() }));
vi.mock(import('../project/db/project_db.ts'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    // No `.env` is loaded, and the database is never connected to.
    withProjectDB: <T>(
      options: { project: Project; logger: Logger },
      fn: (db: ProjectDB) => Promise<T>,
    ) => fn(new original.ProjectDB(options.project, options.logger)),
  };
});
vi.mock(import('../project/db/with_project_db_engine.ts'), () => ({
  withProjectDBEngine: vi.fn(),
}));
vi.mock(import('./declared_tables.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  compareDeclaredTables: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(withProjectDBEngine).mockImplementation((_options, fn) =>
    fn(createMockDBEngine({ query: async () => Table.fromDocuments([{ n: 1 }]) })),
  );
});

const PROJECT: Project = {
  name: 'project',
  dir: '/project',
  config: { fs: { local: {} } },
  local: {},
  worktreeName: null,
};

const TABLES = '@frames/spans/tables.resources.json';

/** A checkout whose `spans` frame reads the declared tables `otel_spans` and `otel_links`. */
async function checkout(): Promise<FrameStore> {
  const fixture = await createFrameFixture({
    '@frames/spans/index.frame.json': {
      view: {
        tables: {
          spans: { table: { from: 'otel_spans' } },
          links: { table: { from: 'otel_links' } },
        },
      },
    },
    '@frames/spans/index.page.json': {
      title: 'Spans',
      page: {
        '@block/context': {
          extend: { rows: { '@expr/query': { from: 'spans', select: ['count() AS n'] } } },
          block: { '@block/stat': { title: 'Spans', value: { '@expr/get': 'rows' } } },
        },
      },
    },
    [TABLES]: {
      resources: {
        otel_spans: {
          enabled: true,
          table: {
            managed: true,
            columns: {
              Name: { type: 'String' },
              Kind: { type: 'LowCardinality(String)', default: "'internal'" },
              Attempts: { type: 'UInt32' },
            },
            engine: { merge_tree: {} },
            order_by: ['Name'],
          },
        },
        otel_links: {
          enabled: true,
          table: {
            managed: true,
            columns: { Name: { type: 'String' } },
            engine: { merge_tree: {} },
            order_by: ['Name'],
          },
        },
        otel_audit: {
          enabled: true,
          table: { managed: false, columns: { Name: { type: 'String' } } },
        },
      },
    },
  });
  return fixture.store({ resources: resourceChecksOf(clickhouseSQLDriver, 'noemata') });
}

/** Runs `noemata test` over `store` and returns what it printed and the exit codes it set. */
async function run(store: FrameStore): Promise<{
  warnings: unknown[];
  errors: unknown[];
  outro: unknown[];
  exit: unknown[];
}> {
  await runTests({
    project: PROJECT,
    store,
    logger: SILENT_LOGGER,
    progress: { mode: 'spinner', more: false },
    ...defaultTestConfiguration(),
  });
  return {
    warnings: vi.mocked(clack.log.warn).mock.calls.map(([line]) => line),
    errors: vi.mocked(clack.log.error).mock.calls.map(([line]) => line),
    outro: vi.mocked(clack.outro).mock.calls.map(([line]) => line),
    exit: vi.mocked(gracefulExit).mock.calls.map(([code]) => code),
  };
}

it('prints the notices and what queries read for each pending table, then renders', async () => {
  const store = await checkout();
  const withPendingTables = vi.spyOn(store, 'withPendingTables');
  const comparison: DeclaredTableComparison = {
    adoptions: [],
    notices: [
      {
        resource: `${TABLES}#otel_audit`,
        table: 'default.otel_audit',
        message: 'The table does not exist.',
      },
    ],
    pending: {
      entries: new Map([
        [
          `${TABLES}#otel_spans`,
          {
            added: {
              columns: new Map([
                ['Kind', { type: 'LowCardinality(String)', default: "'internal'" }],
                ['Attempts', { type: 'UInt32', default: null }],
              ]),
            },
          },
        ],
        [`${TABLES}#otel_links`, { created: {} }],
      ]),
      tables: [
        {
          table: 'default.otel_spans',
          pending: {
            added: {
              columns: new Map([
                ['Kind', { type: 'LowCardinality(String)', default: "'internal'" }],
                ['Attempts', { type: 'UInt32', default: null }],
              ]),
            },
          },
        },
        { table: 'default.otel_links', pending: { created: {} } },
      ],
    },
  };
  vi.mocked(compareDeclaredTables).mockResolvedValue(comparison);

  expect(await run(store)).toMatchInlineSnapshot(`
    {
      "errors": [],
      "exit": [],
      "outro": [
        "Frame states: 1 passed, 0 failed, 0 skipped. Workflows: 0 passed, 0 failed, 0 skipped. Guide states: 0 passed, 0 failed, 0 skipped.",
      ],
      "warnings": [
        "default.otel_audit (@frames/spans/tables.resources.json#otel_audit): The table does not exist.",
        "default.otel_spans: the next publication adds 2 columns to the table. Queries read "Kind" as its default \`'internal'\`, "Attempts" as the default value of \`UInt32\`.",
        "default.otel_links: the table does not exist, and the next publication creates it. Queries read it as a table without rows.",
      ],
    }
  `);
  expect(withPendingTables.mock.calls).toEqual([[comparison.pending.entries]]);
});

it('renders the checked-out store when the next publication adds nothing', async () => {
  const store = await checkout();
  const withPendingTables = vi.spyOn(store, 'withPendingTables');
  vi.mocked(compareDeclaredTables).mockResolvedValue({
    adoptions: [],
    notices: [],
    pending: { entries: new Map(), tables: [] },
  });

  expect(await run(store)).toMatchInlineSnapshot(`
    {
      "errors": [],
      "exit": [],
      "outro": [
        "Frame states: 1 passed, 0 failed, 0 skipped. Workflows: 0 passed, 0 failed, 0 skipped. Guide states: 0 passed, 0 failed, 0 skipped.",
      ],
      "warnings": [],
    }
  `);
  expect(withPendingTables).not.toHaveBeenCalled();
});

it('stops before rendering with the message of publication when it would refuse a table entry', async () => {
  const store = await checkout();
  vi.mocked(compareDeclaredTables).mockRejectedValue(
    new UnsupportedResourcesError([
      {
        resource: `${TABLES}#otel_audit`,
        table: 'default.otel_audit',
        reason: 'The table has no column "Name".',
        ownership: null,
      },
    ]),
  );

  expect(await run(store)).toMatchInlineSnapshot(`
    {
      "errors": [
        "The declared resources cannot be installed: @frames/spans/tables.resources.json#otel_audit on default.otel_audit: The table has no column "Name".",
      ],
      "exit": [
        1,
      ],
      "outro": [
        "Live testing aborted.",
      ],
      "warnings": [],
    }
  `);
  expect(spinner.start).not.toHaveBeenCalled();
});
