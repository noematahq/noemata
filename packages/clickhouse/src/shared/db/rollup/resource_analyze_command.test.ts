import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type {
  PlanDemandInput,
  PlanDemandRecordInput,
  PlanExecutionInput,
  ResourceAnalyzeOptions,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import {
  analyzeResources,
  type ResourceAnalyzeHost,
} from '@noemata/frames/shared/commands/resource_analyze_command.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { planDemandRecord } from '@noemata/frames/shared/db/plan_demand_record.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  createFrameFixture,
  type FrameFixtureFile,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';

const MINUTE = 60_000;
const END = Date.UTC(2026, 0, 1, 12);
const FRAME = 'views/spans';
const RESOURCES_PATH = '@frames/views/spans/acceleration.resources.json';
const EXTRA_PATH = '@frames/views/spans/extra.resources.json';

const SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            Route: "SpanAttributes['http.route']",
            IsError: "StatusCode = 'Error'",
            Requests: 'count()',
            Errors: 'countIf(IsError)',
            ErrorRate: 'Errors / Requests',
          },
        },
      },
      api: { table: { from: 'spans', where: "ServiceName = 'api'" } },
    },
  },
};

/** Imports `spans` from {@link SPANS}; it hosts no resources file. */
const CHECKOUT: FrameDefinition = {
  view: { tables: {}, imports: { [FRAME]: { tables: ['spans'] } } },
};

/** An enabled rollup of the error rate by service and a disabled rollup of requests by service. */
const RESOURCES: ResourcesFileDefinition = {
  resources: {
    red: {
      enabled: true,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName'],
        measures: ['ErrorRate'],
        variants: { '1m': { grain: '1m' } },
      },
    },
    requests: {
      enabled: false,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName'],
        measures: ['Requests'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

const FILES: Record<string, FrameFixtureFile> = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/checkout.frame.json': CHECKOUT,
  [RESOURCES_PATH]: RESOURCES,
};

const STORE_OPTIONS = {
  dialect: clickhouseViewDialect,
  resources: {
    deployment: CLICKHOUSE_COMPILER_DRIVER.deployment,
    dialect: clickhouseViewDialect,
    supports: () => ({ ok: true as const }),
    projectionItem,
    columnType: clickhouseColumnType,
    columnCodec: clickhouseColumnCodec,
    indexType: clickhouseIndexType,
  },
};

/** The demand record of `sql` under the page filters `filters` as the engine records it, compiled against the view of `frame`. */
async function demand(
  plan: string,
  sql: string,
  filters: DBQueryContext['filters'] = [],
  frame = FRAME,
): Promise<PlanDemandInput> {
  const store = (await createFrameFixture(FILES)).store(STORE_OPTIONS);
  const { invocation } = await store.resolveRouteView({ frame: { id: frame, query: {} } });
  using instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const compiled = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined).compile(
    instance,
    clickhouseDialect.parseOrThrow(q.uncached, sql),
    { timerange: { start: END - 120 * MINUTE, end: END }, filters },
  );
  const record = planDemandRecord(plan, compiled.resources, clickhouseDialect);
  store.dispose();
  return { plan, demand: JSON.stringify(record) };
}

/** Executions of `plan` over a window of `windowMinutes` without a bucket. */
function executions(
  plan: string,
  windowMinutes: number,
  count: number,
  serverMs: number,
): PlanExecutionInput {
  return {
    plan,
    bucket_seconds: 0,
    window_seconds: windowMinutes * 60,
    count,
    read_rows: count * 1000,
    read_bytes: count * 10_000,
    server_ms: serverMs,
  };
}

/** Runs the command over {@link FILES} with stores of a fixture that add each overlay. */
async function analyze(args: ResourceAnalyzeOptions) {
  const opened: FrameStore[] = [];
  const base = (await createFrameFixture(FILES)).store(STORE_OPTIONS);
  opened.push(base);
  const host: ResourceAnalyzeHost = {
    frameStore: () => Promise.resolve(base),
    openStore: async ({ injected, files }) => {
      const store = (
        await createFrameFixture({
          ...FILES,
          ...Object.fromEntries(files.map(({ path, text }) => [path, text])),
        })
      ).store({ ...STORE_OPTIONS, overlays: { injected } });
      opened.push(store);
      return store;
    },
    driver: () => Promise.resolve(CLICKHOUSE_COMPILER_DRIVER),
    inputs: null,
  };
  const logs: string[] = [];
  const signal = new AbortController().signal;
  const io = createNonInteractiveCommandIO(
    {
      ...SILENT_COMMAND_OUTPUT,
      log: (level, message) => logs.push(`${level}: ${message}`),
    },
    signal,
  );
  try {
    return { result: await analyzeResources({ args, io, signal, host }), logs };
  } finally {
    for (const store of opened) {
      store.dispose();
    }
  }
}

const cost = (executions: number, serverMs: number) => ({
  executions,
  read_rows: executions * 1000,
  read_bytes: executions * 10_000,
  server_ms: serverMs,
});

/** A plan that a declaration answers for executions without a consumer. */
function withoutConsumer(plan: string, planCost: ReturnType<typeof cost>) {
  return { plan, ...planCost, consumers: [{ consumer: null, ...planCost }] };
}

describe('analyzeResources', () => {
  it('attributes shared levels to every plan, reports a disabled entry and a file-less declaration, and counts what it could not analyze', async () => {
    const [errorRate, errorRateAgain, requests, routes, refused] = await Promise.all([
      demand('p_error_rate', 'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName'),
      demand('p_error_rate_2', 'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName'),
      demand('p_requests', 'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName'),
      demand('p_routes', 'SELECT Route, Requests FROM spans GROUP BY Route'),
      demand('p_refused', 'SELECT Route, row_number() OVER () AS n FROM spans'),
    ]);
    const { result, logs } = await analyze({
      reference_time: END,
      demands: [errorRate, errorRateAgain, requests, routes, refused],
      executions: [
        executions('p_error_rate', 120, 10, 100),
        executions('p_error_rate', 60, 5, 40),
        executions('p_error_rate_2', 120, 2, 30),
        executions('p_requests', 120, 4, 20),
        executions('p_routes', 120, 3, 10),
        executions('p_refused', 120, 1, 7),
        executions('p_unrecorded', 120, 6, 50),
      ],
      resources: [
        {
          ref: `${EXTRA_PATH}#by_route`,
          enabled: false,
          resource: {
            rollup: {
              from: 'spans',
              dimensions: ['Route'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      ],
    });
    expect({ result, logs }).toEqual({
      result: {
        declarations: [
          {
            ref: `${RESOURCES_PATH}#red`,
            kind: 'rollup',
            enabled: true,
            source: 'file',
            answered: [
              withoutConsumer('p_error_rate', cost(15, 140)),
              withoutConsumer('p_error_rate_2', cost(2, 30)),
              withoutConsumer('p_requests', cost(4, 20)),
            ],
            answered_totals: cost(21, 190),
            skipped: [{ code: 'dimension', plans: 1 }],
          },
          {
            ref: `${RESOURCES_PATH}#requests`,
            kind: 'rollup',
            enabled: false,
            source: 'file',
            answered: [withoutConsumer('p_requests', cost(4, 20))],
            answered_totals: cost(4, 20),
            skipped: [
              { code: 'measure', plans: 2 },
              { code: 'dimension', plans: 1 },
            ],
          },
          {
            ref: `${EXTRA_PATH}#by_route`,
            kind: 'rollup',
            enabled: false,
            source: 'input',
            answered: [withoutConsumer('p_routes', cost(3, 10))],
            answered_totals: cost(3, 10),
            skipped: [{ code: 'dimension', plans: 3 }],
          },
        ],
        consumers: [],
        not_analyzed: [
          { reason: 'refused', plans: 1, ...cost(1, 7) },
          { reason: 'no_demand', plans: 1, ...cost(6, 50) },
        ],
        unbound_placeholder_plans: 0,
        levels_without_view_table: 0,
        totals: cost(31, 257),
      },
      logs: [],
    });
  });

  it('analyzes a level with a page filter and counts its plan', async () => {
    const filtered = await demand(
      'p_filtered',
      'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName',
      [{ expression: "ServiceName = 'api'" }],
    );
    const { result } = await analyze({
      reference_time: END,
      demands: [filtered],
      executions: [executions('p_filtered', 120, 4, 20)],
    });
    expect({
      declarations: result.declarations.map(({ ref, answered, skipped }) => ({
        ref,
        answered: answered.map(({ plan }) => plan),
        skipped,
      })),
      not_analyzed: result.not_analyzed,
      unbound_placeholder_plans: result.unbound_placeholder_plans,
    }).toEqual({
      declarations: [
        { ref: `${RESOURCES_PATH}#red`, answered: ['p_filtered'], skipped: [] },
        { ref: `${RESOURCES_PATH}#requests`, answered: ['p_filtered'], skipped: [] },
      ],
      not_analyzed: [],
      unbound_placeholder_plans: 1,
    });
  });

  it('analyzes a level in the view of the frame that recorded it, and a level of a record without view tables in the view of each declaring frame', async () => {
    const [own, imported, old] = await Promise.all([
      demand('p_own', 'SELECT Route, Requests FROM spans GROUP BY Route'),
      demand(
        'p_imported',
        'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
        [],
        'views/checkout',
      ),
      demand('p_old', 'SELECT Route, Requests FROM spans GROUP BY Route'),
    ]);
    const record = JSON.parse(old.demand as string) as PlanDemandRecordInput;
    const withoutViewTables: PlanDemandInput = {
      plan: 'p_old',
      demand: { ...record, levels: record.levels.map(({ view_table: _, ...level }) => level) },
    };
    expect(JSON.parse(imported.demand as string)).toMatchObject({
      levels: [{ view_table: 'views/checkout#spans' }],
    });
    const { result } = await analyze({
      reference_time: END,
      demands: [own, imported, withoutViewTables],
      executions: [
        executions('p_own', 120, 1, 5),
        executions('p_imported', 120, 4, 20),
        executions('p_old', 120, 2, 10),
      ],
      include_disabled: false,
      resources: [
        {
          ref: `${EXTRA_PATH}#api_requests`,
          enabled: true,
          resource: {
            rollup: {
              from: 'api',
              dimensions: ['Route'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      ],
    });
    expect({
      declarations: result.declarations.map(({ ref, answered, skipped }) => ({
        ref,
        answered: answered.map(({ plan }) => plan),
        skipped,
      })),
      levels_without_view_table: result.levels_without_view_table,
    }).toEqual({
      declarations: [
        {
          ref: `${RESOURCES_PATH}#red`,
          answered: ['p_imported'],
          skipped: [{ code: 'dimension', plans: 2 }],
        },
        {
          ref: `${EXTRA_PATH}#api_requests`,
          answered: [],
          // The view of `views/checkout` does not import `api`, so `p_imported` reports no outcome for it.
          skipped: [
            { code: 'not_candidate', plans: 1 },
            { code: 'not_reachable', plans: 1 },
          ],
        },
      ],
      levels_without_view_table: 1,
    });
  });

  it('reports only the declarations of resource_refs and leaves out disabled entries with include_disabled false', async () => {
    const requests = await demand(
      'p_requests',
      'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName',
    );
    const { result } = await analyze({
      reference_time: END,
      demands: [requests],
      executions: [executions('p_requests', 120, 4, 20)],
      resource_refs: [`${RESOURCES_PATH}#red`, `${RESOURCES_PATH}#requests`],
      include_disabled: false,
    });
    expect(result.declarations.map(({ ref, answered }) => ({ ref, answered }))).toEqual([
      { ref: `${RESOURCES_PATH}#red`, answered: [withoutConsumer('p_requests', cost(4, 20))] },
    ]);
  });

  it('analyzes executions without a window for stored columns and skips rollups as no_window', async () => {
    const [routes, bucketed] = await Promise.all([
      demand('p_routes', 'SELECT Route, Requests FROM spans GROUP BY Route'),
      demand('p_bucketed', 'SELECT Route, ErrorRate FROM spans GROUP BY Route'),
    ]);
    const { result } = await analyze({
      reference_time: END,
      demands: [routes, bucketed],
      executions: [
        executions('p_routes', 0, 2, 10),
        { ...executions('p_bucketed', 0, 1, 5), bucket_seconds: 60 },
      ],
      include_disabled: false,
      resources: [
        {
          ref: `${EXTRA_PATH}#route`,
          enabled: true,
          resource: { column: { table: 'spans', expression: "SpanAttributes['http.route']" } },
        },
      ],
    });
    expect({
      declarations: result.declarations.map(({ ref, answered, skipped }) => ({
        ref,
        answered: answered.map(({ plan }) => plan),
        skipped,
      })),
      not_analyzed: result.not_analyzed,
    }).toEqual({
      declarations: [
        {
          ref: `${EXTRA_PATH}#route`,
          answered: ['p_routes', 'p_bucketed'],
          skipped: [],
        },
        { ref: `${RESOURCES_PATH}#red`, answered: [], skipped: [{ code: 'no_window', plans: 2 }] },
      ],
      not_analyzed: [],
    });
  });

  it('attributes the executions a declaration answers to the pages and workflows that ran them', async () => {
    const [shared, rates] = await Promise.all([
      demand('p_shared', 'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName'),
      demand('p_rates', 'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName'),
    ]);
    const page = (frameId: string) => ({ page: { frame_id: frameId } });
    const workflow = { workflow: { ref: '@frames/alerts.workflows.json#errors' } };
    const { result } = await analyze({
      reference_time: END,
      demands: [shared, rates],
      executions: [
        { ...executions('p_shared', 120, 4, 40), frame_id: 'services' },
        { ...executions('p_shared', 120, 2, 20), frame_id: 'overview' },
        executions('p_shared', 120, 1, 5),
        { ...executions('p_rates', 120, 3, 30), workflow: workflow.workflow.ref },
        { ...executions('p_rates', 120, 1, 10), frame_id: 'services' },
      ],
      resource_refs: [`${RESOURCES_PATH}#red`],
    });
    expect({ answered: result.declarations[0]!.answered, consumers: result.consumers }).toEqual({
      answered: [
        {
          plan: 'p_shared',
          ...cost(7, 65),
          consumers: [
            { consumer: page('services'), ...cost(4, 40) },
            { consumer: page('overview'), ...cost(2, 20) },
            { consumer: null, ...cost(1, 5) },
          ],
        },
        {
          plan: 'p_rates',
          ...cost(4, 40),
          consumers: [
            { consumer: workflow, ...cost(3, 30) },
            { consumer: page('services'), ...cost(1, 10) },
          ],
        },
      ],
      consumers: [
        {
          consumer: page('services'),
          totals: cost(5, 50),
          declarations: [{ ref: `${RESOURCES_PATH}#red`, ...cost(5, 50) }],
        },
        {
          consumer: workflow,
          totals: cost(3, 30),
          declarations: [{ ref: `${RESOURCES_PATH}#red`, ...cost(3, 30) }],
        },
        {
          consumer: page('overview'),
          totals: cost(2, 20),
          declarations: [{ ref: `${RESOURCES_PATH}#red`, ...cost(2, 20) }],
        },
      ],
    });
  });
});
