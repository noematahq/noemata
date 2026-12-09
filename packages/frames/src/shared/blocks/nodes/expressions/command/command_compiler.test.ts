import { describe, expect, test } from 'vitest';
import { BehaviorSubject, concat, from, map, of, throwError, timer } from 'rxjs';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { ResourceAnalyzeResult } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { Table } from '@noemata/table/table.ts';
import { catalogTable } from '../../../../catalog/catalog_kind.ts';
import { RESOURCE_CATALOG } from '../../../../catalog/resource_catalog.ts';
import type { CommandRunEvent, CommandRunner } from '../../../../commands/command_runner.ts';
import {
  createMockCommandRunner,
  recordingCommandRunner,
} from '../../../../commands/testing/mock_command_runner.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import { FrameResolverContext } from '../../../runtime/db_runtime_context.ts';
import { probeReducer } from '../../../../runner/probe_block.ts';
import {
  errorMessages,
  serializeTable,
  tableProbe,
} from '../table_factory_expressions/table_factory_expression_test_util.ts';
import { resourceAnalysisTable } from '../../../../commands/resource_analysis_table.ts';
import { commandEventsTable, runCommandTable$ } from './command_compiler.ts';

/**
 * Renders `block` with `commands` on the resolver and returns the table that
 * `@block/probe` reads from `result`, and the error messages.
 * `@block/value_probe` reads the expression in its `value`.
 */
async function renderTable(block: object, commands: CommandRunner | null) {
  const runtime = createMockFrameRuntime();
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture), '@block/value_probe': probeReducer },
    undefined,
    undefined,
    runtime,
    { ...frameRuntimeResolver(runtime), commands },
  );
  engine.render(block as AbstractBlock);
  await engine.waitUntilSettled();
  const error = engine.buildSnapshot().root?.error;
  engine.dispose();
  return { table: capture.table, errors: [...new Set(errorMessages(error))] };
}

/** Renders `expression` as `result` and returns the event rows, or the errors. */
async function render(expression: object, commands: CommandRunner | null, scope = {}) {
  const { table, errors } = await renderTable(
    {
      '@block/context': {
        extend: { ...scope, result: expression },
        block: { '@block/probe': {} },
      },
    },
    commands,
  );
  return errors.length > 0
    ? { errors }
    : {
        rows: serializeTable(table).map(({ Kind, Message, Progress }) => ({
          Kind,
          Message,
          Progress,
        })),
      };
}

/** A result in which one declaration answers plan `a` for one page. */
const ANALYSIS: ResourceAnalyzeResult = {
  declarations: [
    {
      ref: '@frames/a.resources.json#a',
      kind: 'column',
      enabled: true,
      source: 'file',
      answered: [
        {
          plan: 'a',
          executions: 2,
          read_rows: 15,
          read_bytes: 150,
          server_ms: 2,
          consumers: [
            {
              consumer: { page: { frame_id: 'p' } },
              executions: 2,
              read_rows: 15,
              read_bytes: 150,
              server_ms: 2,
            },
          ],
        },
      ],
      answered_totals: { executions: 2, read_rows: 15, read_bytes: 150, server_ms: 2 },
      skipped: [],
    },
  ],
  consumers: [
    {
      consumer: { page: { frame_id: 'p' } },
      totals: { executions: 2, read_rows: 15, read_bytes: 150, server_ms: 2 },
      declarations: [
        {
          ref: '@frames/a.resources.json#a',
          executions: 2,
          read_rows: 15,
          read_bytes: 150,
          server_ms: 2,
        },
      ],
    },
  ],
  not_analyzed: [],
  unbound_placeholder_plans: 0,
  levels_without_view_table: 0,
  totals: { executions: 3, read_rows: 16, read_bytes: 160, server_ms: 2.25 },
};

function resourceRow(
  name: string,
  overrides: Partial<Pick<Extract<ResourceCatalogRow, { Error: null }>, 'Enabled' | 'Kind'>> = {},
): ResourceCatalogRow {
  return {
    Ref: `@frames/a.resources.json#${name}`,
    Name: name,
    Path: '@frames/a.resources.json',
    FrameId: null,
    Route: null,
    OwnerFrameId: '',
    Local: false,
    Enabled: true,
    Change: null,
    Kind: 'projection',
    Table: 'spans',
    Binding: 'a#spans',
    Async: false,
    Importers: ['a'],
    Definition: {
      enabled: overrides.Enabled ?? true,
      projection: { order_by: ['ServiceName'], table: 'spans' },
    },
    Error: null,
    ...overrides,
  };
}

describe('@expr/command', () => {
  test('resolves expression arguments and lists the run events', async () => {
    const { runner, calls } = recordingCommandRunner(
      from<CommandRunEvent[]>([
        { log: 'listing' },
        { progress: { id: 1, message: 'Reading', total: 2 } },
        { progress_update: { id: 1, current: 1, total: 2, message: 'Reading' } },
        { progress_done: { id: 1, message: 'Read' } },
        { outcome: { entries: 2 } },
      ]),
    );
    const rendered = await render(
      {
        '@expr/command': {
          'workflow/list': { owner: { '@expr/get_context': 'owner' }, subtree: true },
        },
      },
      runner,
      { owner: { '@expr/literal': 'services/checkout' } },
    );
    expect({ calls, rendered }).toEqual({
      calls: [
        {
          command: 'workflow/list',
          args: { owner: 'services/checkout', subtree: true },
          format: 'json',
        },
      ],
      rendered: {
        rows: [
          { Kind: 'log', Message: 'listing', Progress: 0 },
          { Kind: 'log', Message: 'Reading', Progress: 0 },
          { Kind: 'progress', Message: '1/2', Progress: 0.5 },
          { Kind: 'log', Message: 'Read', Progress: 0.5 },
          { Kind: 'outcome', Message: '{"entries":2}', Progress: 1 },
        ],
      },
    });
  });

  test('leaves out an argument whose expression resolves to undefined', async () => {
    const { runner, calls } = recordingCommandRunner(from<CommandRunEvent[]>([{ outcome: {} }]));
    await render(
      {
        '@expr/command': {
          'workflow/create': {
            name: { '@expr/get': 'entry.name' },
            title: { '@expr/get': 'entry.title' },
          },
        },
      },
      runner,
      { entry: { '@expr/literal': { name: 'probe' } } },
    );
    expect(calls).toEqual([
      { command: 'workflow/create', args: { name: 'probe' }, format: 'json' },
    ]);
  });

  test('fails without a command runner', async () => {
    expect(await render({ '@expr/command': { 'workflow/list': {} } }, null)).toEqual({
      errors: ['@expr/command cannot run "workflow/list": this host runs no commands'],
    });
  });

  test('errors the panel when the test runner is reached', async () => {
    expect(
      await render({ '@expr/command': { 'resource/list': {} } }, createMockCommandRunner()),
    ).toEqual({
      errors: [
        'This test\'s frame resolver runs no commands; pass a recording runner to run "resource/list".',
      ],
    });
  });

  test('keeps the engine unsettled until a paced run finishes', async () => {
    const { runner } = recordingCommandRunner(
      concat(
        of<CommandRunEvent>({ log: 'started' }),
        timer(30).pipe(map((): CommandRunEvent => ({ outcome: { done: true } }))),
      ),
    );
    expect(await render({ '@expr/command': { 'connector/list': {} } }, runner)).toEqual({
      rows: [
        { Kind: 'log', Message: 'started', Progress: 0 },
        { Kind: 'outcome', Message: '{"done":true}', Progress: 1 },
      ],
    });
  });

  test('errors the panel when the runner fails', async () => {
    const { runner } = recordingCommandRunner(
      concat(
        from<CommandRunEvent[]>([{ log: 'starting' }]),
        throwError(() => new Error('refused')),
      ),
    );
    expect(await render({ '@expr/command': { 'resource/list': {} } }, runner)).toEqual({
      errors: ['refused'],
    });
  });

  test('errors the panel when the command reports a failed outcome', async () => {
    const { runner } = recordingCommandRunner(
      from<CommandRunEvent[]>([{ log: 'starting' }, { failed: { message: 'Permission denied' } }]),
    );
    expect(await render({ '@expr/command': { 'resource/list': {} } }, runner)).toEqual({
      errors: ['Permission denied'],
    });
  });

  test('starts the run once with the first arguments', async () => {
    const { runner, calls } = recordingCommandRunner(
      from<CommandRunEvent[]>([{ outcome: undefined }]),
    );
    const tables: Table[] = [];
    const at = new Date('2026-10-18T10:00:00Z');
    runCommandTable$(
      runner,
      'connector/list',
      of({ ref: 'first' }, { ref: 'second' }),
      null,
      () => at,
    ).subscribe((table) => tables.push(table));
    expect({ calls, last: serializeTable(tables.at(-1)) }).toEqual({
      calls: [{ command: 'connector/list', args: { ref: 'first' }, format: 'json' }],
      last: [{ Time: at.getTime(), Kind: 'outcome', Message: 'Completed', Progress: 1 }],
    });
  });

  test('starts a new run only when the command or an option changes', async () => {
    const { runner, calls } = recordingCommandRunner(from<CommandRunEvent[]>([{ outcome: {} }]));
    const { env, context } = await createInstanceEnv(['@expr/command', '@expr/literal']);
    context.set(
      FrameResolverContext,
      new BehaviorSubject(frameRuntimeResolver(createMockFrameRuntime(), {}, runner)),
    );
    const args = { owner: { '@expr/literal': 'a' }, subtree: true };
    const instance = env.create('@expr/command');
    instance.next({ 'workflow/list': args });
    const subscription = instance.output$.subscribe();
    instance.next({ 'workflow/list': args });
    instance.next({ 'workflow/list': { ...args } });
    instance.next({ 'workflow/list': { ...args, owner: { '@expr/literal': 'b' } } });
    subscription.unsubscribe();

    expect(calls.map((call) => call.args)).toEqual([
      { owner: 'a', subtree: true },
      { owner: 'b', subtree: true },
    ]);
    instance.dispose();
  });

  test('types the columns of an empty run table', () => {
    expect(commandEventsTable([]).names).toEqual(['Time', 'Kind', 'Message', 'Progress']);
  });

  test('passes the tables of resource/analyze demands and executions as rows and resolves to its fact table', async () => {
    const { runner, calls } = recordingCommandRunner(
      from<CommandRunEvent[]>([{ outcome: resourceAnalysisTable(ANALYSIS) }]),
    );
    const { table, errors } = await renderTable(
      {
        '@block/context': {
          extend: {
            demands: {
              '@expr/from_rows': [
                { plan: 'b', demand: '{"plan":"b","levels":[]}' },
                { plan: 'a', demand: '{"plan":"a","levels":[]}' },
              ],
            },
            statements: {
              '@expr/from_rows': [
                {
                  plan: 'a',
                  bucket_seconds: 60,
                  window_seconds: 3600,
                  rows: 10,
                  bytes: 100,
                  server: 1.5,
                },
                {
                  plan: 'a',
                  bucket_seconds: 60,
                  window_seconds: 3600,
                  rows: 5,
                  bytes: 50,
                  server: 0.5,
                },
                {
                  plan: 'b',
                  bucket_seconds: 0,
                  window_seconds: 0,
                  rows: 1,
                  bytes: 10,
                  server: 0.25,
                },
              ],
            },
            analysis: {
              '@expr/command': {
                'resource/analyze': {
                  demands: {
                    '@expr/query': {
                      from: { '@expr/get_context': 'demands' },
                      select: ['plan', 'demand'],
                      order_by: 'plan',
                    },
                  },
                  executions: {
                    '@expr/query': {
                      from: { '@expr/get_context': 'statements' },
                      select: [
                        'plan',
                        'bucket_seconds',
                        'window_seconds',
                        { as: { count: 'count()' } },
                        { as: { read_rows: 'sum(rows)' } },
                        { as: { read_bytes: 'sum(bytes)' } },
                        { as: { server_ms: 'sum(server)' } },
                      ],
                      group_by: ['plan', 'bucket_seconds', 'window_seconds'],
                      order_by: 'plan',
                    },
                  },
                  include_disabled: false,
                },
              },
            },
          },
          block: {
            '@block/context': {
              extend: {
                result: {
                  '@expr/query': {
                    from: { '@expr/get_context': 'analysis' },
                    where: 'Plan IS NOT NULL',
                    select: ['ResourceRef', { as: { Plans: 'count(DISTINCT Plan)' } }],
                    group_by: 'ResourceRef',
                  },
                },
              },
              block: { '@block/probe': {} },
            },
          },
        },
      },
      runner,
    );
    expect({ calls, rows: serializeTable(table), errors }).toEqual({
      calls: [
        {
          command: 'resource/analyze',
          args: {
            demands: [
              { plan: 'a', demand: '{"plan":"a","levels":[]}' },
              { plan: 'b', demand: '{"plan":"b","levels":[]}' },
            ],
            executions: [
              {
                plan: 'a',
                bucket_seconds: 60,
                window_seconds: 3600,
                count: 2,
                read_rows: 15,
                read_bytes: 150,
                server_ms: 2,
              },
              {
                plan: 'b',
                bucket_seconds: 0,
                window_seconds: 0,
                count: 1,
                read_rows: 1,
                read_bytes: 10,
                server_ms: 0.25,
              },
            ],
            include_disabled: false,
          },
          format: 'arrow',
        },
      ],
      rows: [{ ResourceRef: '@frames/a.resources.json#a', Plans: 1n }],
      errors: [],
    });
  });
});

describe('@expr/command with an Arrow result', () => {
  const listing = (...rows: ResourceCatalogRow[]) =>
    recordingCommandRunner(
      from<CommandRunEvent[]>([
        { log: 'listing' },
        { progress_update: { id: 1, current: 1, total: 2, message: 'Reading' } },
        { outcome: catalogTable(RESOURCE_CATALOG, rows) },
      ]),
    );

  test('queries the resource/list table in memory from a context', async () => {
    const { runner, calls } = listing(
      resourceRow('a'),
      resourceRow('b', { Kind: 'rollup', Enabled: false }),
      resourceRow('c', { Kind: 'rollup' }),
    );
    const { table, errors } = await renderTable(
      {
        '@block/context': {
          extend: {
            resources: { '@expr/command': { 'resource/list': { paths: ['@frames/**'] } } },
          },
          block: {
            '@block/context': {
              extend: {
                result: {
                  '@expr/query': {
                    from: { '@expr/get_context': 'resources' },
                    select: {
                      as: {
                        ResourceKind: 'Kind',
                        Resources: 'count()',
                        EnabledResources: 'countIf(Enabled)',
                      },
                    },
                    group_by: 'Kind',
                    order_by: 'ResourceKind',
                  },
                },
              },
              block: { '@block/probe': {} },
            },
          },
        },
      },
      runner,
    );
    expect({ calls, rows: serializeTable(table), errors }).toEqual({
      calls: [{ command: 'resource/list', args: { paths: ['@frames/**'] }, format: 'arrow' }],
      rows: [
        { ResourceKind: 'projection', Resources: 1n, EnabledResources: 1n },
        { ResourceKind: 'rollup', Resources: 2n, EnabledResources: 1n },
      ],
      errors: [],
    });
  });

  test('resolves to the typed empty table of an empty listing', async () => {
    const { runner } = listing();
    const { table } = await renderTable(
      {
        '@block/context': {
          extend: { result: { '@expr/command': { 'resource/list': {} } } },
          block: { '@block/probe': {} },
        },
      },
      runner,
    );
    const schema = (value: Table) =>
      value.toArrow().schema.fields.map(({ name, type }) => [name, String(type)]);
    expect(schema(table!)).toEqual(schema(catalogTable(RESOURCE_CATALOG, [])));
  });

  test('errors the panel when the outcome is not a table', async () => {
    const { runner } = recordingCommandRunner(
      from<CommandRunEvent[]>([{ outcome: { entries: [] } }]),
    );
    expect(
      (
        await renderTable(
          {
            '@block/context': {
              extend: { result: { '@expr/command': { 'resource/list': {} } } },
              block: { '@block/probe': {} },
            },
          },
          runner,
        )
      ).errors,
    ).toEqual(['"resource/list" returned an Arrow result that is not a table']);
  });
});

describe('@expr/command progress', () => {
  const progressRun = () =>
    recordingCommandRunner(
      from<CommandRunEvent[]>([
        { log: 'listing' },
        { progress: { id: 1, message: 'Reading', total: 4 } },
        { progress_update: { id: 1, current: 1, total: 4, message: 'Reading' } },
        { progress: { id: 2, message: 'Planning', total: null } },
        { progress_update: { id: 1, current: 3, total: 4, message: 'Reading' } },
        { progress_done: { id: 1, message: 'Read 4 files' } },
        { progress_update: { id: 2, current: 7, total: null, message: 'Planning' } },
        { outcome: catalogTable(RESOURCE_CATALOG, [resourceRow('a')]) },
      ]),
    );

  /** Runs `command` with a `progress` binding and queries the progress slot as `result`. */
  const progressBlock = (command: string, query: object) => ({
    '@block/context': {
      extend: {
        progress: {
          '@expr/state': {
            defaults: {
              '@expr/empty_table': {
                Time: 'timestamp',
                ID: 'integer',
                Message: 'string',
                Current: 'number',
                Total: 'number',
                Progress: 'number',
                Done: 'boolean',
              },
            },
          },
        },
      },
      block: {
        '@block/context': {
          extend: {
            listed: {
              '@expr/command': {
                [command]: {
                  paths: ['@frames/**'],
                  progress: { '@expr/context_state': 'progress' },
                },
              },
            },
            result: {
              '@expr/query': { from: { '@expr/get_context': 'progress' }, ...query },
            },
          },
          block: {
            '@block/column': [
              { '@block/value_probe': { value: { '@expr/get_context': 'listed' } } },
              { '@block/probe': {} },
            ],
          },
        },
      },
    },
  });

  test('writes the progress indicators of an Arrow command to the binding', async () => {
    const { runner, calls } = progressRun();
    const { table, errors } = await renderTable(
      progressBlock('resource/list', {
        select: ['ID', 'Message', 'Current', 'Total', 'Progress', 'Done'],
        order_by: 'ID',
      }),
      runner,
    );
    expect({ calls, rows: serializeTable(table), errors }).toEqual({
      calls: [{ command: 'resource/list', args: { paths: ['@frames/**'] }, format: 'arrow' }],
      rows: [
        { ID: 1, Message: 'Read 4 files', Current: 3, Total: 4, Progress: 0.75, Done: true },
        { ID: 2, Message: 'Planning', Current: 7, Total: null, Progress: null, Done: false },
      ],
      errors: [],
    });
  });

  test('writes the progress indicators of a JSON command to the binding', async () => {
    const { runner, calls } = progressRun();
    const { table } = await renderTable(
      progressBlock('workflow/list', { select: { as: { Indicators: 'count()' } } }),
      runner,
    );
    expect({ calls, rows: serializeTable(table) }).toEqual({
      calls: [{ command: 'workflow/list', args: { paths: ['@frames/**'] }, format: 'json' }],
      rows: [{ Indicators: 2n }],
    });
  });

  test('errors when the progress binding is not writable', async () => {
    const { runner, calls } = progressRun();
    const { errors } = await renderTable(
      {
        '@block/context': {
          extend: {
            result: {
              '@expr/command': {
                'resource/list': { progress: { '@expr/literal': 'progress' } },
              },
            },
          },
          block: { '@block/probe': {} },
        },
      },
      runner,
    );
    expect({ calls, errors }).toEqual({
      calls: [],
      errors: [
        '@expr/command "resource/list": progress must be a writable binding, such as @expr/context_state',
      ],
    });
  });
});
