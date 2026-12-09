import type {
  RunError,
  RunInspectable,
  RunQuery,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { abortError } from '@noemata/std/abort.ts';
import type { QueryAnalysis } from './query_analysis.ts';
import { SKIP_CODE_MEANINGS } from './query_analysis.ts';
import type { QueryAnalyzer } from './query_analyzer.ts';
import { resourcePageHref } from './usage_page_href.ts';

/**
 * Shared mock data for the debug-panel stories. Fixed base timestamp (also
 * the mock frame's load start) so execution offsets render deterministically.
 */
export const LOAD_START = Date.UTC(2026, 6, 22, 12, 30, 0);
const T0 = LOAD_START;

/** The resources file of the traces view in the stories' resource uses. */
const TRACES_RESOURCES = '@frames/@opentelemetry/views/traces/acceleration.resources.json';

/** The demand record body of the services query's plan. */
const SERVICES_DEMAND = JSON.stringify({
  plan: 'services_by_requests',
  levels: [
    {
      table: 'otel_traces',
      view_table: '@opentelemetry/views/traces#traces',
      timestamp: 'Timestamp',
      group_by: ['ServiceName'],
      where: [],
      aggregates: ['avg(Duration / 1e6)', 'count()'],
      rows: [],
    },
  ],
});

/** The demand record body of the latency query's plan. */
const LATENCY_DEMAND = JSON.stringify({
  plan: 'latency_p95',
  levels: [
    {
      table: 'otel_traces',
      view_table: '@opentelemetry/views/traces#traces',
      timestamp: 'Timestamp',
      group_by: ['toStartOfInterval(Timestamp, INTERVAL 30 second)'],
      where: [],
      aggregates: ['quantile(0.95)(Duration / 1e6)'],
      rows: [],
    },
  ],
});

/**
 * One {@link RunQuery} per `[start, end]` span, ids suffixed `#index`. The
 * owner, context, and timing come from `id` and the spans; `query` carries the
 * SQL layers and any per-query overrides.
 */
function executions(
  id: string,
  query: Omit<RunQuery, 'id' | 'start' | 'end' | 'status' | 'owner' | 'context'> &
    Partial<Pick<RunQuery, 'status' | 'owner' | 'context'>>,
  spans: [number, number][],
): RunQuery[] {
  return spans.map(([start, end], index) => ({
    status: 'ok',
    owner: {
      id,
      source: {
        path: '@frames/@noemata/opentelemetry/services.frame.json',
        line: 24,
        snippet: `{ "@expr/query": "${id}" }`,
        language: 'json',
      },
    },
    context: {
      timerangeStart: T0 - 30 * 60_000,
      timerangeEnd: T0,
      resolution: 'high',
      timezone: 'UTC',
    },
    // Estimate 1 MiB scanned per millisecond unless the fixture sets scannedBytes.
    scannedBytes: (end - start) * 1_048_576,
    ...query,
    id: `${id}#${index}`,
    planKey: id,
    start: T0 + start,
    end: T0 + end,
  }));
}

const SERVICES_QUERIES: RunQuery[] = executions(
  'services_by_requests',
  {
    sourceSQL: [
      'SELECT service, count() AS requests, avg(duration_ms) AS avg_duration',
      'FROM traces',
      'WHERE start >= {start:DateTime64(3)} AND start < {end:DateTime64(3)}',
      'GROUP BY service',
      'ORDER BY requests DESC',
    ].join('\n'),
    semanticSQL: [
      'SELECT service, count() AS requests, avg(duration_ms) AS avg_duration',
      'FROM traces',
      'GROUP BY service',
      'ORDER BY requests DESC',
    ].join('\n'),
    compiledSQL: [
      'SELECT ServiceName AS service, count() AS requests,',
      '  avg(Duration / 1e6) AS avg_duration',
      'FROM otel_traces',
      'WHERE Timestamp >= {start:DateTime64(3)} AND Timestamp < {end:DateTime64(3)}',
      'GROUP BY ServiceName',
      'ORDER BY requests DESC',
      'SETTINGS max_threads = 4',
    ].join('\n'),
    executedSQL: [
      'SELECT ServiceName AS service, count() AS requests,',
      '  avg(Duration / 1e6) AS avg_duration',
      'FROM otel_traces',
      "WHERE Timestamp >= toDateTime64('2026-07-22 12:00:00.000', 3)",
      "  AND Timestamp < toDateTime64('2026-07-22 12:30:00.000', 3)",
      'GROUP BY ServiceName',
      'ORDER BY requests DESC',
      'SETTINGS max_threads = 4',
    ].join('\n'),
    cache: 'miss',
    queueWaitMs: 6,
    proxyQueueWaitMs: 3,
    serverElapsedMs: 28,
    proxyUpstreamMs: 34,
    demand: SERVICES_DEMAND,
    resources: [
      {
        rollup: {
          table: 'noemata_rollup_entry_requests_1m',
          name: 'entry_requests/1m',
          grainMs: 60_000,
          owner: {
            declaration: `${TRACES_RESOURCES}#entry_requests`,
            frame_id: '@opentelemetry/views/traces',
          },
          edges: 'start',
        },
      },
      {
        stored_column: {
          table: 'otel_traces',
          column: '__nm_http_route',
          owner: {
            declaration: `${TRACES_RESOURCES}#traces_http_route`,
            frame_id: '@opentelemetry/views/traces',
          },
        },
      },
    ],
  },
  [
    [1_000, 1_048],
    [31_000, 31_062],
    [61_000, 61_039],
  ],
);

/** A structured query has no authored text, so its source layer *is* the semantic one. */
const ERROR_RATE_SEMANTIC_SQL = [
  'SELECT service, countIf(status = 2) / count() AS error_rate',
  'FROM traces',
  "WHERE service IN ['checkout', 'cart']",
  'GROUP BY service',
].join('\n');

const ERROR_RATE_QUERIES: RunQuery[] = executions(
  'error_rate_by_service',
  {
    sourceSQL: ERROR_RATE_SEMANTIC_SQL,
    semanticSQL: ERROR_RATE_SEMANTIC_SQL,
    compiledSQL: [
      'SELECT ServiceName AS service,',
      '  countIf(StatusCode = 2) / count() AS error_rate',
      'FROM otel_traces',
      'WHERE Timestamp >= {start:DateTime64(3)}',
      '  AND ServiceName IN {qp0:Array(String)}',
      'GROUP BY ServiceName',
    ].join('\n'),
    executedSQL: [
      'SELECT ServiceName AS service,',
      '  countIf(StatusCode = 2) / count() AS error_rate',
      'FROM otel_traces',
      "WHERE Timestamp >= toDateTime64('2026-07-22 12:00:00.000', 3)",
      "  AND ServiceName IN ['checkout', 'cart']",
      'GROUP BY ServiceName',
    ].join('\n'),
    // Captured under the `full` statement policy: the raw bag behind the
    // placeholders the compiled statement keeps. `qp0` is the renderer's
    // anonymous-parameter naming, deliberately distinct from an author's `pN`.
    parameters: { start: '2026-07-22 12:00:00.000', qp0: ['checkout', 'cart'] },
    // Dispatched behind the services query, so much of its wall time is the
    // wait for a permit.
    cache: 'miss',
    queueWaitMs: 41,
    proxyQueueWaitMs: 19,
    serverElapsedMs: 88,
    proxyUpstreamMs: 97,
  },
  [
    [1_200, 1_353],
    [31_200, 31_310],
  ],
);

const LATENCY_QUERIES: RunQuery[] = executions(
  'latency_p95',
  {
    sourceSQL: [
      'SELECT toStartOfInterval(start, {resolution:Interval}) AS bucket,',
      '  quantile(0.95)(duration_ms) AS p95',
      'FROM traces',
      'GROUP BY bucket ORDER BY bucket',
    ].join('\n'),
    semanticSQL: [
      'SELECT toStartOfInterval(start, {resolution:Interval}) AS bucket,',
      '  quantile(0.95)(duration_ms) AS p95',
      'FROM traces',
      'GROUP BY bucket ORDER BY bucket',
    ].join('\n'),
    compiledSQL: [
      'SELECT toStartOfInterval(Timestamp, INTERVAL 30 second) AS bucket,',
      '  quantile(0.95)(Duration / 1e6) AS p95',
      'FROM otel_traces',
      'GROUP BY bucket ORDER BY bucket',
    ].join('\n'),
    executedSQL: [
      'SELECT toStartOfInterval(Timestamp, INTERVAL 30 second) AS bucket,',
      '  quantile(0.95)(Duration / 1e6) AS p95',
      'FROM otel_traces',
      'GROUP BY bucket ORDER BY bucket',
    ].join('\n'),
    cache: 'miss',
    queueWaitMs: 12,
    proxyQueueWaitMs: 8,
    serverElapsedMs: 96,
    proxyUpstreamMs: 108,
    demand: LATENCY_DEMAND,
    context: {
      timerangeStart: T0 - 30 * 60_000,
      timerangeEnd: T0,
      resolution: 'high',
      timezone: 'UTC',
      interval: '30s',
    },
    resources: [
      {
        skipped_rollup: {
          name: 'entry_requests/1m',
          code: 'grain',
          reason: "the rollup's grain of 1m does not divide the level's bucket of 30s",
        },
      },
      {
        skipped_rollup: {
          name: 'entry_latency/5m',
          code: 'measure',
          reason: 'the rollup stores no states for quantile(0.95)(Duration)',
        },
      },
    ],
  },
  [
    [2_000, 2_204],
    [32_000, 32_158],
    [62_000, 62_431],
    [92_000, 92_187],
  ],
);

const TOKEN_COST_QUERIES: RunQuery[] = executions(
  'token_cost_by_model',
  {
    sourceSQL: [
      'SELECT model, sum(tokens.total) AS tokens, sum(cost_usd) AS cost',
      'FROM claude_code',
      'GROUP BY model',
    ].join('\n'),
    semanticSQL: [
      'SELECT model, sum(tokens.total) AS tokens, sum(cost_usd) AS cost',
      'FROM claude_code',
      'GROUP BY model',
    ].join('\n'),
    compiledSQL: [
      "SELECT LogAttributes['model'] AS model,",
      '  sum(tokens_total) AS tokens, sum(cost_usd) AS cost',
      'FROM otel_logs',
      'GROUP BY model',
    ].join('\n'),
    executedSQL: [
      "SELECT LogAttributes['model'] AS model,",
      '  sum(tokens_total) AS tokens, sum(cost_usd) AS cost',
      'FROM otel_logs',
      'GROUP BY model',
    ].join('\n'),
  },
  [[1_500, 1_512]],
);

const TOKEN_COST_ERRORS: RunError[] = [
  {
    id: 'error-1',
    name: 'RuntimeError',
    message:
      'Unknown expression `sum(tokens.total)` — no scalar `tokens.total` on view `claude_code`',
    stack: [
      'RuntimeError: Unknown expression `sum(tokens.total)` — no scalar `tokens.total` on view `claude_code`',
      '    at Engine.recordNodeError (packages/frames/src/shared/blocks/runtime/engine.ts:929:19)',
      '    at NodeInstanceManager.render (packages/frames/src/shared/blocks/runtime/node_instance/node_instance_manager.ts:212:11)',
      '    at SnapshotBuilder.build (packages/frames/src/shared/blocks/runtime/snapshot.ts:87:14)',
      '    at Engine.buildSnapshot (packages/frames/src/shared/blocks/runtime/engine.ts:301:26)',
    ].join('\n'),
    queryIds: ['token_cost_by_model#0'],
  },
  {
    id: 'error-2',
    name: 'ExpressionError',
    message: 'Failed to compile `@expr/stat_query`: property `value` is required',
    stack: [
      'ExpressionError: Failed to compile `@expr/stat_query`: property `value` is required',
      '    at compileExpression (packages/frames/src/shared/blocks/nodes/expressions/expression.ts:141:9)',
    ].join('\n'),
    queryIds: [],
  },
];

const SERVICES_SNIPPET = [
  '{',
  '  "@block/panel": {',
  '    "title": "Services",',
  '    "body": [',
  '      {',
  '        "@block/table": {',
  '          "rows": { "@expr/query": "services_by_requests" },',
  '          "columns": [',
  '            { "value": "service" },',
  '            { "value": "requests", "unit": "count" }',
  '          ]',
  '        }',
  '      }',
  '    ]',
  '  }',
  '}',
].join('\n');

const TOKEN_COST_SNIPPET = [
  '{',
  '  "@block/stat": {',
  '    "title": "Token cost",',
  '    "value": { "@expr/stat_query": { "value": "sum(tokens.total)" } }',
  '  }',
  '}',
].join('\n');

export const INSPECTABLES: RunInspectable[] = [
  {
    id: 'services_overview',
    source: {
      path: '@frames/@noemata/opentelemetry/services.frame.json',
      line: 12,
      snippet: SERVICES_SNIPPET,
      language: 'json',
    },
    queries: [...SERVICES_QUERIES, ...ERROR_RATE_QUERIES],
    errors: [],
    children: [
      {
        id: 'services_overview/header/0',
        source: { path: '@frames/@noemata/opentelemetry/services.frame.json', line: 18 },
        queries: [],
        errors: [],
        children: [],
      },
      {
        id: 'services_overview/body/0',
        source: { path: '@frames/@noemata/opentelemetry/services.frame.json', line: 24 },
        queries: LATENCY_QUERIES,
        errors: [],
        children: [
          {
            id: 'services_overview/body/0/items/2',
            source: {
              path: '@frames/@noemata/opentelemetry/services.frame.json',
              line: 31,
            },
            queries: [],
            errors: [],
            children: [],
          },
        ],
      },
    ],
  },
  {
    id: 'token_cost',
    source: {
      path: '@frames/@noemata/claude-code/token_cost.frame.json',
      line: 4,
      snippet: TOKEN_COST_SNIPPET,
      language: 'json',
    },
    queries: TOKEN_COST_QUERIES,
    errors: TOKEN_COST_ERRORS,
    children: [],
  },
  {
    id: 'latency_histogram',
    source: { path: '@frames/@noemata/opentelemetry/latency.frame.json', line: 9 },
    queries: LATENCY_QUERIES,
    errors: [],
    children: [],
  },
];

/**
 * The tree as it reads right after Clear: the frame's inspectables are still
 * registered, with nothing captured against them.
 */
export const CLEARED_INSPECTABLES: RunInspectable[] = INSPECTABLES.map(withoutActivity);

function withoutActivity(node: RunInspectable): RunInspectable {
  return { ...node, queries: [], errors: [], children: node.children.map(withoutActivity) };
}

/** The page of a declaration of the traces view in the stories. */
const tracesResourcePage = (name: string) =>
  resourcePageHref('@opentelemetry/views/traces', `${TRACES_RESOURCES}#${name}`);

/**
 * An analysis of the services plan: an enabled rollup answers it, and a
 * disabled stored column would answer it if enabled.
 */
export const ANSWERING_ANALYSIS: QueryAnalysis = {
  answers: [
    {
      ref: `${TRACES_RESOURCES}#entry_requests`,
      name: 'entry_requests',
      kind: 'rollup',
      href: tracesResourcePage('entry_requests'),
    },
  ],
  wouldAnswer: [
    {
      ref: `${TRACES_RESOURCES}#traces_service_name`,
      name: 'traces_service_name',
      kind: 'column',
      href: tracesResourcePage('traces_service_name'),
    },
  ],
  skipped: [],
  notAnalyzed: [],
};

/** An analysis of the latency plan: two rollups refuse it, for its bucket and its quantile. */
export const REFUSED_ANALYSIS: QueryAnalysis = {
  answers: [],
  wouldAnswer: [],
  skipped: [
    {
      ref: `${TRACES_RESOURCES}#entry_requests`,
      name: 'entry_requests',
      kind: 'rollup',
      href: tracesResourcePage('entry_requests'),
      code: 'grain',
      meaning: SKIP_CODE_MEANINGS.grain,
    },
    {
      ref: `${TRACES_RESOURCES}#entry_latency`,
      name: 'entry_latency',
      kind: 'rollup',
      href: tracesResourcePage('entry_latency'),
      code: 'measure',
      meaning: SKIP_CODE_MEANINGS.measure,
    },
  ],
  notAnalyzed: [],
};

/** An analysis of a plan with a level whose demand the record refuses. */
export const NOT_ANALYZED_ANALYSIS: QueryAnalysis = {
  answers: [],
  wouldAnswer: [],
  skipped: [],
  notAnalyzed: ['refused'],
};

/**
 * A {@link QueryAnalyzer} for the stories: resolves with `outcome`, rejects
 * with an error, or stays loading until its signal aborts.
 */
export function storyAnalyzer(outcome: QueryAnalysis | Error | 'loading'): QueryAnalyzer {
  return (_request, signal) =>
    new Promise<QueryAnalysis>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(abortError()), { once: true });
      if (outcome instanceof Error) {
        reject(outcome);
      } else if (outcome !== 'loading') {
        resolve(outcome);
      }
    });
}
