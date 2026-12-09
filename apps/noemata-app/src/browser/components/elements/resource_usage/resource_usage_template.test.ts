import noop from 'lodash-es/noop.js';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import {
  createTestEngine,
  renderAndSettle,
} from '@noemata/frames/shared/blocks/nodes/testing/create_test_engine.ts';
import type { SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import {
  cpuLookupTable,
  EXECUTIONS,
  usageBlock,
  usageContextDocuments,
  type ExecutionRow,
  type UsageBlock,
} from './resource_usage_fixtures.ts';

/** Error messages of snapshot nodes, in snapshot order. */
function errors(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    node.forEach((child) => errors(child, out));
    return out;
  }
  if (node === null || typeof node !== 'object') {
    return out;
  }
  const snapshot = node as Partial<SnapshotNode>;
  if (snapshot.error) {
    out.push(`${snapshot.type}: ${snapshot.error.message}`);
  }
  for (const value of Object.values(node)) {
    errors(value, out);
  }
  return out;
}

function nodes(node: unknown, type: string, out: SnapshotNode[] = []): SnapshotNode[] {
  if (Array.isArray(node)) {
    for (const child of node) {
      nodes(child, type, out);
    }
    return out;
  }
  if (node === null || typeof node !== 'object') {
    return out;
  }
  const snapshot = node as Partial<SnapshotNode>;
  if (snapshot.type === type) {
    out.push(snapshot as SnapshotNode);
  }
  for (const value of Object.values(node)) {
    nodes(value, type, out);
  }
  return out;
}

/** Returns displayed cell text for named columns in the table panel matching `title`. */
function tableRows(root: unknown, title: string, columns: string[]): string[][] {
  const panel = nodes(root, '@element/panel').find(
    (node) =>
      nodes(node, '@element/table').length > 0 &&
      collect((node.props as { children?: { title?: unknown } }).children?.title, '@element/text', [
        'text',
      ]).some((text) => text.startsWith(title)),
  );
  const props = nodes(panel, '@element/table')[0]?.props as
    | {
        children: {
          columns: { props: { displayed: { id: string }[] } };
          rows: Record<string, unknown>[];
        };
      }
    | undefined;
  if (props === undefined) {
    return [];
  }
  const ids = props.children.columns.props.displayed.map(({ id }) => id);
  return props.children.rows.map((row) =>
    columns.map((column) =>
      collect(row[`c${ids.indexOf(column)}`], '@element/text', ['text']).join(' '),
    ),
  );
}

/** Returns panel text in snapshot order, excluding the title. */
function panelTexts(root: unknown, title: string): string[] {
  const panel = nodes(root, '@element/panel').find((node) =>
    collect((node.props as { children?: { title?: unknown } }).children?.title, '@element/text', [
      'text',
    ]).includes(title),
  );
  const { title: _title, ...body } =
    (panel?.props as { children?: Record<string, unknown> } | undefined)?.children ?? {};
  return collect(body, '@element/text', ['text']);
}

/** Named string props of matching nodes in snapshot order. */
function collect(node: unknown, type: string, keys: string[]): string[] {
  return nodes(node, type).flatMap((match) => {
    const props = (match.props ?? {}) as Record<string, unknown>;
    return keys.flatMap((key) => (typeof props[key] === 'string' ? [props[key]] : []));
  });
}

/** The statements the templates sent to the database in the current test. */
const lookups: string[] = [];

beforeEach(() => {
  lookups.length = 0;
});
afterEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
});

async function render(block: UsageBlock, executions: readonly ExecutionRow[] = EXECUTIONS) {
  const runtime = createMockFrameRuntime({
    contextDocuments: usageContextDocuments(),
    // The lists' deferred CPU time column is the only query the templates send to the database.
    engine: {
      query: async (query: QueryFragment) => {
        const sql = typeof query === 'string' ? query : query.sql;
        lookups.push(sql);
        return cpuLookupTable(sql, executions);
      },
    },
  });
  const engine = await createTestEngine(undefined, undefined, noop, runtime);
  try {
    const snapshot = await renderAndSettle(engine, usageBlock(block, executions) as never);
    expect(errors(snapshot.root)).toEqual([]);
    return snapshot;
  } finally {
    engine.dispose();
  }
}

describe('@noemata/resources usage templates', () => {
  test('sends no CPU lookup and leaves CPU time empty while Load CPU time is unchecked', async () => {
    // An `@expr/local_state` `id` is stored as `id/<id>` in every frame.
    localStorageStore.set('id/manage_load_cpu', false);
    const snapshot = await render('query_list');
    expect({
      lookups,
      cpu: tableRows(snapshot.root, 'Query plans', ['CpuTime']).slice(0, 2),
    }).toEqual({ lookups: [], cpu: [[''], ['']] });
  });

  test('lists plans by bytes read with the disabled resources that would answer them', async () => {
    const snapshot = await render('query_list');
    // The lookup has the host scope of `plan_executions`, so CPU time covers the rows' statements only.
    expect(lookups).toEqual([
      "SELECT Plan, sum(CpuMs) AS CpuTime FROM noemata_queries WHERE IsFinished AND DeploymentName = _deployment_name AND Plan IN (SELECT Plan FROM visible) AND (FrameId != '' AND (_host_frame_id = '' OR FrameId = _host_frame_id OR startsWith(FrameId, concat(_host_frame_id, '/'))) OR QueryFrameId != '' AND (_host_frame_id = '' OR QueryFrameId = _host_frame_id OR startsWith(QueryFrameId, concat(_host_frame_id, '/')))) GROUP BY Plan",
    ]);
    expect(tableRows(snapshot.root, 'Query plans', ['Consumer', 'Suggestions'])).toEqual([
      ['@opentelemetry/overview', '0'],
      ['@opentelemetry/logs', '1'],
      ['@opentelemetry/detectors/error_logs', '1'],
      ['@opentelemetry/services', '0'],
      ['@opentelemetry/services/{ServiceName}/endpoints', '0'],
      ['2 consumers', '1'],
      ['@opentelemetry/detectors/error_rate', '0'],
      ['@noemata/+/detections', '0'],
      ['@opentelemetry/services/frontend', '0'],
      ['@opentelemetry/services/checkout', '0'],
    ]);
    expect(
      tableRows(snapshot.root, 'Query plans', ['Consumer', 'ServerTime', 'CpuTime']).slice(0, 3),
    ).toMatchInlineSnapshot(`
        [
          [
            "@opentelemetry/overview",
            "4.7h",
            "2.4h",
          ],
          [
            "@opentelemetry/logs",
            "4.2h",
            "2.1h",
          ],
          [
            "@opentelemetry/detectors/error_logs",
            "3.1h",
            "1.5h",
          ],
        ]
      `);
    expect(tableRows(snapshot.root, 'Query plans', ['Consumer', 'ConsumerKind', 'Read']))
      .toMatchInlineSnapshot(`
      [
        [
          "@opentelemetry/overview",
          "page",
          "480 GB",
        ],
        [
          "@opentelemetry/logs",
          "page",
          "420 GB",
        ],
        [
          "@opentelemetry/detectors/error_logs",
          "workflow",
          "350 GB",
        ],
        [
          "@opentelemetry/services",
          "page",
          "310 GB",
        ],
        [
          "@opentelemetry/services/{ServiceName}/endpoints",
          "page",
          "260 GB",
        ],
        [
          "2 consumers",
          "page",
          "238 GB",
        ],
        [
          "@opentelemetry/detectors/error_rate",
          "workflow",
          "190 GB",
        ],
        [
          "@noemata/+/detections",
          "page",
          "50 GB",
        ],
        [
          "@opentelemetry/services/frontend",
          "page",
          "24 GB",
        ],
        [
          "@opentelemetry/services/checkout",
          "page",
          "22.5 GB",
        ],
      ]
    `);
  });

  test('groups page instances by route with the disabled resources that would answer them', async () => {
    const snapshot = await render('page_list');
    // The lookup has the host scope and page-only filter of `page_plans`.
    expect(lookups).toEqual([
      "SELECT Route, sum(CpuMs) AS CpuTime FROM noemata_queries WHERE IsFinished AND DeploymentName = _deployment_name AND Route IN (SELECT Route FROM visible) AND Plan != '' AND WorkflowRef = '' AND FrameId != '' AND (_host_frame_id = '' OR FrameId = _host_frame_id OR startsWith(FrameId, concat(_host_frame_id, '/'))) GROUP BY Route",
    ]);
    expect(tableRows(snapshot.root, 'Pages', ['Route', 'Suggestions'])).toEqual([
      ['@opentelemetry/overview', '0'],
      ['@opentelemetry/logs', '1'],
      ['@opentelemetry/services', '0'],
      ['@opentelemetry/services/{ServiceName}/endpoints', '0'],
      ['@noemata/+/detections', '1'],
      ['@opentelemetry/services/{ServiceName}', '0'],
      ['@noemata/+/detections/{Rule}', '1'],
    ]);
    expect(tableRows(snapshot.root, 'Pages', ['Route', 'ServerTime', 'CpuTime']).slice(0, 3))
      .toMatchInlineSnapshot(`
        [
          [
            "@opentelemetry/overview",
            "4.7h",
            "2.4h",
          ],
          [
            "@opentelemetry/logs",
            "4.2h",
            "2.1h",
          ],
          [
            "@opentelemetry/services",
            "3.3h",
            "1.7h",
          ],
        ]
      `);
    expect(tableRows(snapshot.root, 'Pages', ['Route', 'Instances', 'Plans']))
      .toMatchInlineSnapshot(`
      [
        [
          "@opentelemetry/overview",
          "1",
          "1",
        ],
        [
          "@opentelemetry/logs",
          "1",
          "1",
        ],
        [
          "@opentelemetry/services",
          "1",
          "1",
        ],
        [
          "@opentelemetry/services/{ServiceName}/endpoints",
          "1",
          "1",
        ],
        [
          "@noemata/+/detections",
          "1",
          "2",
        ],
        [
          "@opentelemetry/services/{ServiceName}",
          "11",
          "11",
        ],
        [
          "@noemata/+/detections/{Rule}",
          "1",
          "1",
        ],
      ]
    `);
  });

  test("shows a plan's cost, the resources that would answer it, and its consumers", async () => {
    const plan = EXECUTIONS.filter((row) => row.plan === 'logs/severity-timeline');
    const snapshot = await render('query_detail', plan);
    expect(panelTexts(snapshot.root, 'Cost')).toMatchInlineSnapshot(`
      [
        "1.9K runs · 1 consumer",
        "420 GB (25%)",
        "4.2h (18%)",
        "221.1 MB read · 7.9s server time",
        "p50 420ms · p95 1.9s",
        "640 MB",
      ]
    `);
    expect(
      tableRows(snapshot.root, 'Resources', ['Name', 'KindLabel', 'Answered server time']),
    ).toEqual([['severity', 'stored column', '4.2h · 1.9K runs']]);
    expect(tableRows(snapshot.root, 'Consumers', ['Consumer', 'ConsumerKind', 'Runs']))
      .toMatchInlineSnapshot(`
      [
        [
          "@opentelemetry/logs",
          "page",
          "1.9K",
        ],
      ]
    `);
  });

  test("shows a page's cost, the resources that would answer its plans, plans, and instances", async () => {
    const page = EXECUTIONS.filter((row) => row.frame_id === '@noemata/+/detections');
    const snapshot = await render('page_detail', page);
    expect(panelTexts(snapshot.root, 'Cost')).toMatchInlineSnapshot(`
      [
        "1.12K runs · 1 instance · 2 plans",
        "190 GB (11%)",
        "2h (8%)",
        "169.6 MB read · 6.3s server time",
        "p50 420ms · p95 1.9s",
        "640 MB",
      ]
    `);
    expect(
      tableRows(snapshot.root, 'Resources', ['Name', 'KindLabel', 'Answered server time']),
    ).toEqual([['levels/5m', 'rollup', '1.4h · 820 runs']]);
    expect(tableRows(snapshot.root, 'Query plans', ['Runs', 'Suggestions'])).toEqual([
      ['820', '1'],
      ['300', '0'],
    ]);
    expect(tableRows(snapshot.root, 'Query plans', ['Runs', 'Read', 'Server time', 'Memory']))
      .toMatchInlineSnapshot(`
      [
        [
          "820",
          "140 GB",
          "1.4h (73%)",
          "peak 341.5 KB (74%)",
        ],
        [
          "300",
          "50 GB",
          "31.7m (27%)",
          "peak 333.3 KB (26%)",
        ],
      ]
    `);
    expect(tableRows(snapshot.root, 'Instances', ['FrameId', 'Plans'])).toMatchInlineSnapshot(`
      [
        [
          "@noemata/+/detections",
          "2",
        ],
      ]
    `);
  });

  test('lists the resources that would answer the plans of workflows', async () => {
    const snapshot = await render('workflow_resources');
    expect(
      tableRows(snapshot.root, 'Resources for workflow queries', [
        'WorkflowRef',
        'Name',
        'Plans',
        'Runs',
        'ServerTime',
        'ServerTimeShare',
      ]),
    ).toEqual([['@opentelemetry/detectors/error_logs', 'severity', '1', '2.02K', '3.1h', '100%']]);
  });
});
