import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  ResourcesFileDefinition,
  ResourcesFileDefinitionOverride,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { planDemandRecord } from '@noemata/frames/shared/db/plan_demand_record.ts';
import {
  analyzePlanDemand,
  type PlanDemandAnalysis,
  type PlanDemandLevelGroup,
} from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import { PlanDemandWindowError } from '@noemata/frames/shared/db/resources/plan_demand_analysis_errors.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';

const MINUTE = 60_000;
const START = Date.UTC(2026, 0, 1);
const END = START + 120 * MINUTE;
const FRAME = 'views/spans';
const RESOURCES_PATH = '@frames/views/spans/acceleration.resources.json';
const OVERRIDES_PATH = '@frames/views/spans/acceleration.resources.overrides.json';

/** The `views/spans` frame with `Route` defined as `route`. */
function spansFrame(route: string): FrameDefinition {
  return {
    view: {
      tables: {
        spans: {
          table: {
            from: 'otel_traces',
            timestamp: 'Timestamp',
            with: {
              ServiceName: "ResourceAttributes['service.name']",
              Service: "ResourceAttributes['service.name']",
              ServiceKey: 'lower(ServiceName)',
              Route: route,
              IsError: "StatusCode = 'Error'",
              Requests: 'count()',
              Errors: 'countIf(IsError)',
              ErrorRate: 'Errors / Requests',
            },
          },
        },
        api: { table: { from: 'spans', where: "ServiceName = 'api'" } },
        langs: { table: { from: 'spans', with: { Lang: "SpanAttributes['lang']" } } },
        depths: {
          timeseries: {
            from: 'otel_metrics_gauge',
            timestamp: 'TimeUnix',
            identity: ['MetricName', 'Attributes'],
            with: {
              QueueDepth: {
                level: {
                  value: 'Value',
                  where: "MetricName = 'queue.depth'",
                  reduce: 'max',
                  combine: 'sum',
                },
              },
            },
          },
        },
      },
    },
  };
}

const SPANS = spansFrame("SpanAttributes['http.route']");

/**
 * `spans` has an error-rate rollup by service, stored columns for `Route` and
 * an undefined expression, and a disabled requests rollup by service. `api`
 * has a requests rollup by route.
 */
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
    route: {
      enabled: true,
      column: { table: 'spans', expression: "SpanAttributes['http.route']" },
    },
    method: {
      enabled: true,
      column: { table: 'spans', expression: "SpanAttributes['http.method']" },
    },
    api_routes: {
      enabled: true,
      rollup: {
        from: 'api',
        dimensions: ['Route'],
        measures: ['Requests'],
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

/** Declares `otel_traces` with the columns that {@link SPANS} reads. */
const TABLES: ResourcesFileDefinition = {
  resources: {
    otel_traces: {
      enabled: true,
      table: {
        managed: false,
        columns: {
          Timestamp: { type: 'DateTime64(9)' },
          StatusCode: { type: 'LowCardinality(String)' },
          ResourceAttributes: { type: 'Map(LowCardinality(String), String)' },
          SpanAttributes: { type: 'Map(LowCardinality(String), String)' },
        },
      },
    },
  },
};

/** Imports the `spans` table from {@link SPANS}. */
const CHECKOUT: FrameDefinition = {
  view: { tables: {}, imports: { [FRAME]: { tables: ['spans'] } } },
};

/** Imports the `api` and `spans` tables. */
const ROUTES: FrameDefinition = {
  view: { tables: {}, imports: { [FRAME]: { tables: ['api', 'spans'] } } },
};

/**
 * Creates a view instance for `frame` using {@link SPANS}, {@link CHECKOUT},
 * {@link ROUTES}, and {@link RESOURCES}. Optional `overrides` are injected
 * as an overrides file, and optional `tables` are a second resources file. The compiler records statement demand without
 * installed resources.
 */
async function fixture(
  options: {
    frame?: string;
    spans?: FrameDefinition;
    overrides?: ResourcesFileDefinitionOverride;
    tables?: ResourcesFileDefinition;
  } = {},
) {
  const files = {
    ...(options.tables === undefined
      ? {}
      : { '@frames/views/spans/tables.resources.json': options.tables }),
    '@frames/views/spans.frame.json': options.spans ?? SPANS,
    '@frames/views/checkout.frame.json': CHECKOUT,
    '@frames/views/routes.frame.json': ROUTES,
    [RESOURCES_PATH]: RESOURCES,
  };
  const store = (await createFrameFixture(files)).store({
    dialect: clickhouseViewDialect,
    resources: {
      deployment: CLICKHOUSE_COMPILER_DRIVER.deployment,
      dialect: clickhouseViewDialect,
      supports: () => ({ ok: true }),
      projectionItem,
      columnType: clickhouseColumnType,
      columnCodec: clickhouseColumnCodec,
      indexType: clickhouseIndexType,
    },
    ...(options.overrides === undefined
      ? {}
      : {
          overlays: {
            injected: new Map([[OVERRIDES_PATH, JSON.stringify(options.overrides)]]),
          },
        }),
  });
  const { invocation } = await store.resolveRouteView({
    frame: { id: options.frame ?? FRAME, query: {} },
  });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const recording = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, {
    now: () => END,
  });
  return {
    instance,
    /** Compiles `sql` under `context` and returns its recorded demand levels. */
    levels(sql: string, context: DBQueryContext) {
      const compiled = recording.compile(
        instance,
        clickhouseDialect.parseOrThrow(q.uncached, sql),
        context,
      );
      return planDemandRecord('plan', compiled.resources, clickhouseDialect).levels;
    },
    /** Analyzes `groups` for the declarations named by `keys`, or for every declaration when `keys` is null. */
    analyze(groups: readonly PlanDemandLevelGroup[], keys: readonly string[] | null = null) {
      return analyzePlanDemand({
        driver: CLICKHOUSE_COMPILER_DRIVER,
        instance,
        declarations: keys === null ? null : new Set(keys.map(ref)),
        groups,
      });
    },
    [Symbol.dispose]() {
      instance[Symbol.dispose]();
      store.dispose();
    },
  };
}

const ref = (key: string) => `${RESOURCES_PATH}#${key}`;
const SPANS_TABLE = 'views/spans#spans';
const API_TABLE = 'views/spans#api';
const WINDOW = { start: START, end: END };

const RED_ANSWERS = {
  declaration: ref('red'),
  kind: 'rollup',
  view_table: SPANS_TABLE,
  answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
};

/** Returns the `red` rollup skip with `code` and `reason`. */
function redSkipped(code: string, reason: string) {
  return {
    declaration: ref('red'),
    kind: 'rollup',
    view_table: SPANS_TABLE,
    skipped: [{ variant: '1m', code, reason }],
  };
}

/** Returns the skip for a column `key` whose expression the level does not read. */
function columnNotRead(key: string) {
  return {
    declaration: ref(key),
    kind: 'column',
    view_table: SPANS_TABLE,
    skipped: [
      {
        variant: null,
        code: 'not_read',
        reason: `the level reads no expression that the column of ${ref(key)} stores`,
      },
    ],
  };
}

/** Returns the expected stored-column answer for a level reading column `key`. */
function columnRead(key: string) {
  return {
    declaration: ref(key),
    kind: 'column',
    view_table: SPANS_TABLE,
    answers: { stored_column: { column: expect.stringMatching(/^__nm_[0-9a-f]{8}$/) } },
  };
}

const DISABLED = {
  declaration: ref('requests'),
  kind: 'rollup',
  view_table: SPANS_TABLE,
  skipped: [
    {
      variant: null,
      code: 'disabled',
      reason: `${ref('requests')} is disabled, and a compile reads only enabled declarations`,
    },
  ],
};
const API_NOT_REACHABLE = {
  declaration: ref('api_routes'),
  kind: 'rollup',
  view_table: API_TABLE,
  skipped: [
    {
      variant: null,
      code: 'not_reachable',
      reason: `routing does not reach ${ref('api_routes')}, bound to ${API_TABLE}, from the level's table ${SPANS_TABLE}`,
    },
  ],
};

/** The declaration outcomes of the only level of the only group of `analysis`. */
function declarationsOf(analysis: PlanDemandAnalysis) {
  const [level] = analysis.groups[0]!.levels;
  return level !== undefined && 'declarations' in level ? level.declarations : level;
}

/** Builds a two-hour context from `START`, with an optional bucket interval. */
function context(interval?: { value: number; unit: 'seconds' | 'minutes' }): DBQueryContext {
  const timerange = { start: START, end: END };
  return interval === undefined ? { timerange } : { timerange, resolution: { interval }, interval };
}

describe('analyzePlanDemand', () => {
  it("reports the rollup variant that answers a grouped level, the disabled declaration, and a declaration on a derived table that routing does not reach from the level's table", async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
      context(),
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                RED_ANSWERS,
                columnNotRead('route'),
                columnNotRead('method'),
                DISABLED,
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('skips a rollup whose grain does not divide the bucket width', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      'SELECT _time_bucket, ServiceName, ErrorRate FROM spans GROUP BY _time_bucket, ServiceName',
      context({ value: 30, unit: 'seconds' }),
    );
    expect(
      compiled.analyze([
        { levels, bucketMs: 30_000, window: { lengthMs: 120 * MINUTE, end: END } },
      ]),
    ).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                redSkipped('grain', 'grain 1 minute does not divide the 30 seconds bucket'),
                columnNotRead('route'),
                columnNotRead('method'),
                DISABLED,
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('reads the time bucket of a level whose bucket width the rollup grain divides', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      'SELECT _time_bucket, ServiceName, ErrorRate FROM spans GROUP BY _time_bucket, ServiceName',
      context({ value: 5, unit: 'minutes' }),
    );
    expect(compiled.analyze([{ levels, bucketMs: 5 * MINUTE, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                RED_ANSWERS,
                columnNotRead('route'),
                columnNotRead('method'),
                DISABLED,
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('skips a rollup that stores no dimension of a grouping, which a stored column answers', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      "SELECT SpanAttributes['http.method'] AS Method, ErrorRate FROM spans GROUP BY Method",
      context(),
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                redSkipped('dimension', `${ref('red')} stores no dimension SpanAttributes`),
                columnNotRead('route'),
                columnRead('method'),
                DISABLED,
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('answers a level of a derived table with the rollup declared on it', async () => {
    using compiled = await fixture();
    const levels = compiled.levels('SELECT Route, Requests FROM api GROUP BY Route', context());
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: API_TABLE,
              unbound_placeholders: [],
              declarations: [
                redSkipped('dimension', `${ref('red')} stores no dimension Route`),
                columnRead('route'),
                columnNotRead('method'),
                DISABLED,
                {
                  declaration: ref('api_routes'),
                  kind: 'rollup',
                  view_table: API_TABLE,
                  answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('lists the placeholder of a page filter, which the analysis has no value for', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
      {
        ...context(),
        filters: [{ expression: "Route = '/checkout'" }],
      },
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: ['_filter_0_0'],
              declarations: [
                redSkipped('dimension', `${ref('red')} stores no dimension Route`),
                columnRead('route'),
                columnNotRead('method'),
                DISABLED,
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('reports the refusal of a level whose demand the record does not describe', async () => {
    using compiled = await fixture();
    const levels = compiled.levels('SELECT Route, row_number() OVER () AS n FROM spans', {});
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [{ levels: [{ table: 'otel_traces', refused: 'window' }] }],
    });
  });

  it('answers a level with a disabled declaration that an override enables', async () => {
    using compiled = await fixture({ overrides: { resources: { requests: { enabled: true } } } });
    const levels = compiled.levels(
      'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName',
      context(),
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                RED_ANSWERS,
                columnNotRead('route'),
                columnNotRead('method'),
                {
                  declaration: ref('requests'),
                  kind: 'rollup',
                  view_table: SPANS_TABLE,
                  answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
                },
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('answers a level with a declaration that only an override file holds', async () => {
    using compiled = await fixture({
      overrides: {
        resources: {
          by_route: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['Route'],
              measures: ['Requests'],
              variants: { '5m': { grain: '5m' } },
            },
          },
        },
      },
    });
    const levels = compiled.levels('SELECT Route, Requests FROM spans GROUP BY Route', context());
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: SPANS_TABLE,
              unbound_placeholders: [],
              declarations: [
                redSkipped('dimension', `${ref('red')} stores no dimension Route`),
                columnRead('route'),
                columnNotRead('method'),
                DISABLED,
                {
                  declaration: ref('by_route'),
                  kind: 'rollup',
                  view_table: SPANS_TABLE,
                  answers: { rollup: { variant: '5m', grain_ms: 5 * MINUTE, edges: 'none' } },
                },
                API_NOT_REACHABLE,
              ],
            },
          ],
        },
      ],
    });
  });

  it('compiles a declaration over the table a view imports from the declaring frame', async () => {
    using compiled = await fixture({ frame: 'views/checkout' });
    const levels = compiled.levels(
      'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
      context(),
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: 'views/checkout#spans',
              unbound_placeholders: [],
              declarations: [
                RED_ANSWERS,
                columnNotRead('route'),
                columnNotRead('method'),
                DISABLED,
              ],
            },
          ],
        },
      ],
    });
  });

  it('reads a declared scalar that the record expands inside a larger grouping element by its name', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      "SELECT concat(ServiceName, '-') AS Key, ErrorRate FROM spans GROUP BY Key",
      context(),
    );
    expect(
      declarationsOf(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['red'])),
    ).toEqual([RED_ANSWERS]);
  });

  it('reads a series measure that the record holds as its aggregate call by its name', async () => {
    using compiled = await fixture({
      overrides: {
        resources: {
          depth: {
            enabled: true,
            rollup: {
              from: 'depths',
              dimensions: ['MetricName', 'Attributes'],
              measures: ['QueueDepth'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    const levels = compiled.levels('SELECT QueueDepth FROM depths', context());
    expect(levels).toEqual([
      expect.objectContaining({
        aggregates: [
          expect.stringContaining(
            "maxMapIf(map(cityHash64(MetricName, Attributes), Value), MetricName = 'queue.depth')",
          ),
        ],
      }),
    ]);
    expect(
      declarationsOf(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['depth'])),
    ).toEqual([
      {
        declaration: ref('depth'),
        kind: 'rollup',
        view_table: 'views/spans#depths',
        answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
      },
    ]);
  });

  it('reads a declared scalar whose definition holds another declared scalar by the outer name', async () => {
    using compiled = await fixture({
      overrides: {
        resources: {
          by_key: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['ServiceKey'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    // The record holds `concat(lower(ResourceAttributes['service.name']), '-')`.
    // Rewriting the inner definition to `ServiceName` would miss `by_key`, which stores `ServiceKey`.
    const levels = compiled.levels(
      "SELECT concat(ServiceKey, '-') AS Key, Requests FROM spans GROUP BY Key",
      context(),
    );
    expect(
      declarationsOf(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['by_key'])),
    ).toEqual([
      {
        declaration: ref('by_key'),
        kind: 'rollup',
        view_table: SPANS_TABLE,
        answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
      },
    ]);
  });

  it('keeps changed definitions and rewrites unchanged definitions to their names', async () => {
    const levels = await (async () => {
      using recorded = await fixture();
      return [
        ...recorded.levels('SELECT Route, Requests FROM spans GROUP BY Route', context()),
        ...recorded.levels(
          "SELECT concat(ServiceName, '-') AS Key, Requests FROM spans GROUP BY Key",
          context(),
        ),
      ];
    })();
    using compiled = await fixture({
      spans: spansFrame("SpanAttributes['url.template']"),
      overrides: {
        resources: {
          by_route: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['ServiceName', 'Route'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    const analysis = compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['by_route']);
    expect(
      analysis.groups[0]!.levels.map((level) =>
        'declarations' in level ? level.declarations : level,
      ),
    ).toEqual([
      [
        {
          declaration: ref('by_route'),
          kind: 'rollup',
          view_table: SPANS_TABLE,
          skipped: [
            {
              variant: '1m',
              code: 'dimension',
              reason: `${ref('by_route')} stores no dimension SpanAttributes`,
            },
          ],
        },
      ],
      [
        {
          declaration: ref('by_route'),
          kind: 'rollup',
          view_table: SPANS_TABLE,
          answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
        },
      ],
    ]);
  });

  it('writes the name that the installed declaration reads among names with one definition, and otherwise the first declared', async () => {
    // `ServiceName` and `Service` have one definition, which the record holds inside `upper(…)`.
    using compiled = await fixture({
      overrides: {
        resources: {
          by_service: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['Service'],
              measures: ['ErrorRate'],
              variants: { '1m': { grain: '1m' } },
            },
          },
          by_route: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['Route'],
              measures: ['ErrorRate'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    const levels = compiled.levels(
      'SELECT upper(Service) AS Upper, ErrorRate FROM spans GROUP BY Upper',
      context(),
    );
    expect(
      declarationsOf(
        compiled.analyze(
          [{ levels, bucketMs: null, window: WINDOW }],
          ['red', 'by_service', 'by_route'],
        ),
      ),
    ).toEqual([
      RED_ANSWERS,
      {
        declaration: ref('by_service'),
        kind: 'rollup',
        view_table: SPANS_TABLE,
        answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
      },
      {
        declaration: ref('by_route'),
        kind: 'rollup',
        view_table: SPANS_TABLE,
        skipped: [
          {
            variant: '1m',
            code: 'dimension',
            reason: `${ref('by_route')} stores no dimension ServiceName`,
          },
        ],
      },
    ]);
  });

  it('compiles a declaration over the import of its table when the view imports a table derived from it first', async () => {
    const { api, ...tables } = SPANS.view!.tables!;
    using compiled = await fixture({
      frame: 'views/routes',
      spans: { view: { ...SPANS.view, tables: { api: api!, ...tables } } },
    });
    const levels = compiled.levels(
      'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
      context(),
    );
    expect(
      declarationsOf(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['red'])),
    ).toEqual([RED_ANSWERS]);
  });

  it("reads a scalar that only the level's derived table declares by its name", async () => {
    using compiled = await fixture({
      overrides: {
        resources: {
          by_lang: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: [{ as: { Lang: "SpanAttributes['lang']" } }],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    // The record holds `SpanAttributes['lang'] != ''`, which `spans` declares no name for.
    const levels = compiled.levels(
      "SELECT Lang, Requests FROM langs WHERE Lang != '' GROUP BY Lang",
      context(),
    );
    expect(compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['by_lang'])).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: 'views/spans#langs',
              unbound_placeholders: [],
              declarations: [
                {
                  declaration: ref('by_lang'),
                  kind: 'rollup',
                  view_table: SPANS_TABLE,
                  answers: { rollup: { variant: '1m', grain_ms: MINUTE, edges: 'none' } },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('compiles each declaration over its own view table for a level whose recorded table the view no longer has', async () => {
    using compiled = await fixture();
    const levels = compiled
      .levels('SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName', context())
      .map((level) => ({ ...level, view_table: 'views/spans#renamed' }));
    expect(
      compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['red', 'api_routes']),
    ).toEqual({
      groups: [
        {
          levels: [
            {
              table: 'otel_traces',
              view_table: null,
              unbound_placeholders: [],
              declarations: [
                RED_ANSWERS,
                {
                  declaration: ref('api_routes'),
                  kind: 'rollup',
                  view_table: API_TABLE,
                  skipped: [
                    {
                      variant: null,
                      code: 'not_candidate',
                      reason: `the level does not hold the conjunct ResourceAttributes['service.name'] = 'api' of ${API_TABLE}`,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('skips a declaration for a level that reads a name the declared table does not list', async () => {
    using compiled = await fixture({ tables: TABLES });
    const levels = [
      {
        table: 'otel_traces',
        view_table: SPANS_TABLE,
        timestamp: 'Timestamp',
        group_by: ['Kind'],
        where: [],
        aggregates: ['max(Timestamp)'],
        rows: [],
      },
    ];
    const reason =
      'the level reads "Kind", which the `table` declaration of "otel_traces" does not list';
    expect(
      declarationsOf(
        compiled.analyze([{ levels, bucketMs: null, window: WINDOW }], ['red', 'route']),
      ),
    ).toEqual([
      {
        declaration: ref('red'),
        kind: 'rollup',
        view_table: SPANS_TABLE,
        skipped: [{ variant: null, code: 'not_candidate', reason }],
      },
      {
        declaration: ref('route'),
        kind: 'column',
        view_table: SPANS_TABLE,
        skipped: [{ variant: null, code: 'not_candidate', reason }],
      },
    ]);
  });

  it('compiles the stored columns of a group without a window and skips its rollups as no_window', async () => {
    using compiled = await fixture();
    const levels = compiled.levels(
      "SELECT Route, ErrorRate FROM spans WHERE Route != '' GROUP BY Route",
      {},
    );
    expect(
      declarationsOf(
        compiled.analyze([{ levels, bucketMs: 60_000, window: null }], ['red', 'route']),
      ),
    ).toEqual([
      {
        declaration: ref('red'),
        kind: 'rollup',
        view_table: SPANS_TABLE,
        skipped: [
          {
            variant: null,
            code: 'no_window',
            reason: `the executions have no window, and ${ref('red')} answers only the buckets that cover one`,
          },
        ],
      },
      columnRead('route'),
    ]);
  });

  it('refuses a window that does not end after its start', async () => {
    using compiled = await fixture();
    expect(() =>
      compiled.analyze([{ levels: [], bucketMs: null, window: { start: END, end: START } }]),
    ).toThrow(PlanDemandWindowError);
  });
});
