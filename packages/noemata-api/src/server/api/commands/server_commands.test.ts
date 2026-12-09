import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLICKHOUSE_COMPILER_DRIVER } from '@noemata/clickhouse/shared/testing/clickhouse_compiler_driver.ts';
import { clickhouseViewDialect } from '@noemata/clickhouse/shared/db/query_compiler/lower_measures.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { textContents, withHash } from '@noemata/cwd/file_system';
import type { FileLayer } from '@noemata/cwd/file_layer';
import type { PlanDemandRecordInput } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { CatalogPlanner } from '@noemata/frames/shared/catalog/catalog_planner.ts';
import { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createServerCommandHost, createServerCommands } from './server_commands.ts';

const NO_PLANNER: CatalogPlanner = { plan: async () => ({ changes: new Map(), errors: [] }) };

let lifetime: AbortController;

beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const io = () => createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, lifetime.signal);

it('opens the store at the requested revision or latest by default', async () => {
  const registry = createServerCommands();
  const opened: { method: string; revision: DeploymentRevisionSelector }[] = [];
  const refused = new Error('The test opens no store');
  const context = {
    io: io(),
    signal: lifetime.signal,
    emit: () => {},
    host: {
      frameStore: async (revision: DeploymentRevisionSelector) => {
        opened.push({ method: 'frameStore', revision });
        throw refused;
      },
      workspace: async (revision: DeploymentRevisionSelector) => {
        opened.push({ method: 'workspace', revision });
        throw refused;
      },
      credentials: statusCredentialClient(async () => []),
      openStore: async () => {
        throw refused;
      },
      driver: async () => CLICKHOUSE_COMPILER_DRIVER,
      engine: async () => {
        throw refused;
      },
    },
  };
  const pinned = { pinned: { id: 'r1' } };
  await expect(registry.run('workflow/list', 'json', { revision: pinned }, context)).rejects.toBe(
    refused,
  );
  await expect(registry.run('resource/list', 'json', {}, context)).rejects.toBe(refused);
  await expect(
    registry.run(
      'workflow/disable',
      'json',
      { ref: '@frames/a.workflows.json#a', revision: pinned },
      context,
    ),
  ).rejects.toBe(refused);
  await expect(
    registry.run('connector/enable', 'json', { ref: '@frames/a.connectors.json#a' }, context),
  ).rejects.toBe(refused);
  expect(opened).toEqual([
    { method: 'frameStore', revision: pinned },
    { method: 'frameStore', revision: 'latest' },
    { method: 'workspace', revision: pinned },
    { method: 'workspace', revision: 'latest' },
  ]);
});

it('writes through the workspace at the head and refuses a pinned revision behind it', async () => {
  const path = '@frames/alerts.workflows.json';
  const workflows = JSON.stringify({
    workflows: {
      check: {
        title: 'Check',
        enabled: true,
        schedule: false,
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
    },
  });
  const draft = new MemoryLayer({
    id: 'draft',
    files: [withHash({ path, contents: { string: workflows } })],
  });
  const history = { headID: async () => 'r2' } as unknown as DeploymentHistory;
  await using resources = new AsyncDisposableStack();
  const host = createServerCommandHost({
    layersFor: async () => ({
      layers: [draft],
      history,
      planner: NO_PLANNER,
      dialect: TEST_VIEW_DIALECT,
      areaLayers: [],
    }),
    openEngine: async () => {
      throw new Error('The test opens no engine');
    },
    driver: async () => CLICKHOUSE_COMPILER_DRIVER,
    store: { credentials: null },
    credentials: statusCredentialClient(async () => []),
    resources,
    signal: lifetime.signal,
  });
  const registry = createServerCommands();
  const context = { io: io(), signal: lifetime.signal, emit: () => {}, host };
  const behind = registry.run(
    'workflow/disable',
    'json',
    { ref: `${path}#check`, revision: { pinned: { id: 'r1' } } },
    context,
  );
  await expect(behind).rejects.toMatchObject({
    name: 'CommandFailedError',
    statusCode: 409,
    message:
      'The workspace is at revision r1, the deployment is at r2. Refresh and run the command again.',
  });
  const result = await registry.run(
    'workflow/disable',
    'json',
    { ref: `${path}#check`, revision: { pinned: { id: 'r2' } } },
    context,
  );
  const [read] = await draft.read([{ path, hash: null }], lifetime.signal);
  expect({
    result,
    text: read !== undefined && 'file' in read ? textContents(read.file.contents) : null,
  }).toEqual({
    result: { path, pointer: '/workflows/check/enabled', changed: true, applies: 'on_publish' },
    text: workflows.replace('"enabled":true', '"enabled":false'),
  });
});

const SPANS_PATH = '@frames/views/spans.frame.json';
const RESOURCES_PATH = '@frames/views/spans/acceleration.resources.json';
const EXTRA_PATH = '@frames/views/spans/extra.resources.json';

/** The rollup of `Requests` by `ServiceName` over `spans`. */
const BY_SERVICE = {
  rollup: {
    from: 'spans',
    dimensions: ['ServiceName'],
    measures: ['Requests'],
    variants: { '1m': { grain: '1m' } },
  },
};

/** The demand record of `SELECT ServiceName, Requests FROM spans GROUP BY ServiceName`. */
const SERVICE_DEMAND: PlanDemandRecordInput = {
  plan: 'p_service',
  levels: [
    {
      table: 'otel_traces',
      view_table: 'views/spans#spans',
      timestamp: 'Timestamp',
      group_by: ["ResourceAttributes['service.name']"],
      where: [],
      aggregates: ['count()'],
      rows: ["ResourceAttributes['service.name']"],
    },
  ],
};

/** A draft with the `spans` view and a disabled rollup of it. */
function analysisDraft(): MemoryLayer {
  const files = {
    [SPANS_PATH]: {
      view: {
        tables: {
          spans: {
            table: {
              from: 'otel_traces',
              timestamp: 'Timestamp',
              with: { ServiceName: "ResourceAttributes['service.name']", Requests: 'count()' },
            },
          },
        },
      },
    },
    [RESOURCES_PATH]: { resources: { by_service: { enabled: false, ...BY_SERVICE } } },
  };
  return new MemoryLayer({
    id: 'draft',
    files: Object.entries(files).map(([path, definition]) =>
      withHash({ path, contents: { string: JSON.stringify(definition) } }),
    ),
  });
}

/**
 * Returns the server host over {@link analysisDraft} and the stores its
 * `openStore` opened. `layersFor` records the revisions it receives.
 * `openEngine` records the layers it receives and fails.
 */
function analysisHost(resources: AsyncDisposableStack) {
  const area: FileLayer[] = [new MemoryLayer({ id: 'area', files: [] })];
  const engineLayers: (readonly FileLayer[])[] = [];
  const revisions: DeploymentRevisionSelector[] = [];
  const host = createServerCommandHost({
    layersFor: async (revision) => {
      revisions.push(revision);
      return {
        layers: [analysisDraft()],
        history: { headID: async () => 'r1' } as unknown as DeploymentHistory,
        planner: NO_PLANNER,
        dialect: clickhouseViewDialect,
        areaLayers: area,
      };
    },
    openEngine: async (layers) => {
      engineLayers.push(layers);
      throw new Error('The test opens no engine');
    },
    driver: async () => CLICKHOUSE_COMPILER_DRIVER,
    store: { credentials: null },
    credentials: statusCredentialClient(async () => []),
    resources,
    signal: lifetime.signal,
  });
  const opened: FrameStore[] = [];
  return {
    area,
    engineLayers,
    revisions,
    opened,
    host: {
      ...host,
      openStore: async (...args: Parameters<typeof host.openStore>) => {
        const store = await host.openStore(...args);
        opened.push(store);
        return store;
      },
    },
  };
}

it('analyzes the demands and executions of its arguments over a draft with injected overrides and an added file, and disposes the stores with the run', async () => {
  const dispose = vi.spyOn(FrameStore.prototype, 'dispose');
  const resources = new AsyncDisposableStack();
  const { host, opened, engineLayers, revisions } = analysisHost(resources);
  const revision = { pinned: { id: 'r1' } };
  const execution = {
    plan: 'p_service',
    bucket_seconds: 0,
    window_seconds: 7200,
    count: 4,
    read_rows: 4000,
    read_bytes: 40_000,
    server_ms: 20,
  };
  const result = await createServerCommands().run(
    'resource/analyze',
    'json',
    {
      reference_time: Date.UTC(2026, 0, 1, 12),
      revision,
      demands: [{ plan: 'p_service', demand: SERVICE_DEMAND }],
      executions: [execution],
      resources: [{ ref: `${EXTRA_PATH}#by_service_too`, enabled: false, resource: BY_SERVICE }],
    },
    { io: io(), signal: lifetime.signal, emit: () => {}, host },
  );
  const disposedBeforeRun = opened.filter((store) => dispose.mock.contexts.includes(store));
  await resources.disposeAsync();
  const answered = { executions: 4, read_rows: 4000, read_bytes: 40_000, server_ms: 20 };
  expect({
    result,
    opened: opened.length,
    disposedBeforeRun: disposedBeforeRun.length,
    disposedAfterRun: opened.every((store) => dispose.mock.contexts.includes(store)),
    engines: engineLayers.length,
    revisions,
  }).toEqual({
    result: {
      declarations: [
        {
          ref: `${RESOURCES_PATH}#by_service`,
          kind: 'rollup',
          enabled: false,
          source: 'file',
          answered: [
            { plan: 'p_service', ...answered, consumers: [{ consumer: null, ...answered }] },
          ],
          answered_totals: answered,
          skipped: [],
        },
        {
          ref: `${EXTRA_PATH}#by_service_too`,
          kind: 'rollup',
          enabled: false,
          source: 'input',
          answered: [
            { plan: 'p_service', ...answered, consumers: [{ consumer: null, ...answered }] },
          ],
          answered_totals: answered,
          skipped: [],
        },
      ],
      consumers: [],
      not_analyzed: [],
      unbound_placeholder_plans: 0,
      levels_without_view_table: 0,
      totals: answered,
    },
    opened: 1,
    disposedBeforeRun: 0,
    disposedAfterRun: true,
    engines: 0,
    // The base store and the store with the injected overrides and the added file.
    revisions: [revision, revision],
  });
  dispose.mockRestore();
});

it('reads the inputs through an engine over the area layers when the arguments hold neither demands nor executions', async () => {
  await using resources = new AsyncDisposableStack();
  const { host, area, engineLayers, revisions } = analysisHost(resources);
  await expect(
    createServerCommands().run(
      'resource/analyze',
      'json',
      { window: '1h' },
      { io: io(), signal: lifetime.signal, emit: () => {}, host },
    ),
  ).rejects.toThrow('The test opens no engine');
  expect({ engineLayers, revisions: new Set(revisions) }).toEqual({
    engineLayers: [area],
    revisions: new Set(['latest']),
  });
});

it('resolves the arrow format to the fact table of the analysis', async () => {
  await using resources = new AsyncDisposableStack();
  const { host } = analysisHost(resources);
  const table = await createServerCommands().run(
    'resource/analyze',
    'arrow',
    {
      reference_time: Date.UTC(2026, 0, 1, 12),
      demands: [{ plan: 'p_service', demand: SERVICE_DEMAND }],
      executions: [
        {
          plan: 'p_service',
          bucket_seconds: 0,
          window_seconds: 7200,
          frame_id: 'views/spans',
          count: 4,
          read_rows: 4000,
          read_bytes: 40_000,
          server_ms: 20,
        },
      ],
    },
    { io: io(), signal: lifetime.signal, emit: () => {}, host },
  );
  expect(table.toRecords()).toEqual([
    {
      ResourceRef: `${RESOURCES_PATH}#by_service`,
      Name: 'by_service',
      Path: RESOURCES_PATH,
      Kind: 'rollup',
      Enabled: false,
      Source: 'file',
      Plan: 'p_service',
      ConsumerKind: 'page',
      FrameId: 'views/spans',
      WorkflowRef: null,
      Executions: 4,
      ReadRows: 4000,
      ReadBytes: 40_000,
      ServerMs: 20,
      ConsumerExecutions: 4,
      ConsumerReadBytes: 40_000,
      ConsumerServerMs: 20,
      TotalExecutions: 4,
      TotalReadBytes: 40_000,
      TotalServerMs: 20,
    },
  ]);
});
