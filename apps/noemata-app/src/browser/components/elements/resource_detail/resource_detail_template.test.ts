import noop from 'lodash-es/noop.js';
import { describe, expect, test } from 'vitest';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import {
  createTestEngine,
  renderAndSettle,
} from '@noemata/frames/shared/blocks/nodes/testing/create_test_engine.ts';
import type { SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import {
  declaration,
  DISABLED_COLUMN,
  DISABLED_ROLLUP,
  ENABLED_COLUMN,
  ENABLED_PROJECTION,
  ENABLED_ROLLUP,
  PENDING_ROLLUP,
  resourceBlock,
  resourceContextDocuments,
} from './resource_detail_fixtures.ts';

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
    out.push(`${snapshot.type}: ${snapshot.error.message.split('\n')[0]}`);
  }
  for (const value of Object.values(node)) {
    errors(value, out);
  }
  return out;
}

/** Collects matching snapshot nodes in snapshot order. */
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

/** Named string props of matching nodes in snapshot order. */
function collect(node: unknown, type: string, keys: string[]): string[] {
  return nodes(node, type).flatMap((match) => {
    const props = (match.props ?? {}) as Record<string, unknown>;
    return keys.flatMap((key) => (typeof props[key] === 'string' ? [props[key]] : []));
  });
}

/** Column labels of every `@element/kv` in snapshot order. */
function kvLabels(root: unknown): string[] {
  return nodes(root, '@element/kv').flatMap((kv) => {
    const sections = (kv.props as { sections: Array<{ columns: Array<{ label: string | null }> }> })
      .sections;
    return sections.flatMap((section) => section.columns.map((column) => column.label ?? ''));
  });
}

/**
 * Label and displayed value of each `@element/kv` pair after the first kv,
 * which holds the shared Definition rows. A value is the text of its text
 * elements, or the code of its code element.
 */
function definitionPairs(root: unknown): Record<string, string> {
  return Object.fromEntries(
    nodes(root, '@element/kv')
      .slice(1)
      .flatMap((kv) => {
        const props = kv.props as {
          sections: Array<{ columns: Array<{ label: string | null }> }>;
          children: { values: Record<string, unknown> };
        };
        const labels = props.sections.flatMap((section) =>
          section.columns.map((column) => column.label ?? ''),
        );
        return labels.map((label, index) => {
          const value = props.children.values[`v${index}`];
          const code = collect(value, '@element/code', ['code']);
          return [
            label,
            code.length > 0 ? code.join('\n') : collect(value, '@element/text', ['text']).join(' '),
          ];
        });
      }),
  );
}

/** Returns displayed cell text for the `columns` of the first table in the panel titled `title`. */
function tableRows(root: unknown, title: string, columns: string[]): string[][] {
  const panel = nodes(root, '@element/panel').find((node) =>
    collect((node.props as { children?: { title?: unknown } }).children?.title, '@element/text', [
      'text',
    ]).includes(title),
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

async function render(template: 'list' | 'detail', rows: ResourceCatalogRow[]) {
  const runtime = createMockFrameRuntime({ contextDocuments: resourceContextDocuments() });
  const engine = await createTestEngine(undefined, undefined, noop, runtime);
  try {
    const snapshot = await renderAndSettle(engine, resourceBlock(template, rows) as never);
    expect(errors(snapshot.root)).toEqual([]);
    return snapshot;
  } finally {
    engine.dispose();
  }
}

async function renderDetail(row: ResourceCatalogRow) {
  return render('detail', [row]);
}

describe('@noemata/resources detail template', () => {
  test('shows the definition and the stored size of an installed column', async () => {
    const snapshot = await renderDetail(ENABLED_COLUMN);
    expect(collect(snapshot.root, '@element/badge', ['title'])).toEqual([
      'stored column',
      'published',
    ]);
    expect(collect(snapshot.root, '@element/checkbox', ['title'])).toEqual(['Enabled']);
    expect(kvLabels(snapshot.root)).toEqual([
      'Name',
      'Kind',
      'File',
      'Owning frame',
      'Table',
      'Publication',
      'Expression',
      'Index',
    ]);
    expect(definitionPairs(snapshot.root)).toEqual({
      Expression: "LogAttributes['noemata.alert.level']",
      Index: 'set',
    });
    expect(nodes(snapshot.root, '@element/link').map((link) => link.props?.to)).toEqual([
      {
        file: {
          path: '@frames/@noemata/+/detections/acceleration.resources.json',
          entry: 'alert_level',
        },
      },
      { frame_id: '+/manage/queries/5c1f0e3a9b7d4e2f8a6c0b1d3e5f7a9c' },
      { frame_id: '+/manage/queries/d2039f9370cb9b4ece706d9dcecb1458' },
      { frame_id: '+/manage/queries/d2039f9370cb9b4ece706d9dcecb1458' },
      { frame_id: '+/manage/queries/5c1f0e3a9b7d4e2f8a6c0b1d3e5f7a9c' },
    ]);
    expect(collect(snapshot.root, '@element/stat', ['label'])).toEqual([
      'on disk',
      'statements',
      'by those statements',
      'of those statements',
      '2 plans · 1 pages · 1 workflows',
      '30% of all reads',
      '30% of all server time',
    ]);
    expect(collect(snapshot.root, '@element/text', ['text'])).toContain('Runs it answers');
  });

  test('lists the plans a stored column answers and the pages and workflows that ran them', async () => {
    const snapshot = await renderDetail(ENABLED_COLUMN);
    expect({
      plans: tableRows(snapshot.root, 'Answered plans', [
        'Plan',
        'Consumers',
        'Runs',
        'Read',
        'ServerTime',
      ]),
      consumers: tableRows(snapshot.root, 'Pages and workflows', [
        'Consumer',
        'Kind',
        'Plans',
        'Runs',
        'ServerTime',
        'ServerTimeShare',
      ]),
    }).toEqual({
      plans: [
        ['d2039f9370cb9b4ece706d9dcecb1458', '1', '90', '90 MB', '4.5s'],
        ['5c1f0e3a9b7d4e2f8a6c0b1d3e5f7a9c', '1', '30', '30 MB', '1.5s'],
      ],
      consumers: [
        ['@noemata', 'page', '1', '90', '4.5s', '45%'],
        [
          '@frames/@noemata/detectors.workflows.json#workflow_failing',
          'workflow',
          '1',
          '30',
          '1.5s',
          '50%',
        ],
      ],
    });
  });

  test('shows what a disabled rollup would answer, including executions of no page or workflow', async () => {
    const snapshot = await renderDetail(DISABLED_ROLLUP);
    expect({
      labels: collect(snapshot.root, '@element/stat', ['label']),
      title: collect(snapshot.root, '@element/text', ['text']).includes('Runs it would answer'),
      consumers: tableRows(snapshot.root, 'Pages and workflows', [
        'Consumer',
        'Kind',
        'Runs',
        'ServerTimeShare',
      ]),
    }).toEqual({
      labels: ['1 plans · 1 pages · 0 workflows', '25% of all reads', '25% of all server time'],
      title: true,
      consumers: [
        ['@noemata', 'page', '90', '45%'],
        ['no page or workflow', 'none', '10', ''],
      ],
    });
  });

  test('lists the plans that read a stored column by server time', async () => {
    const snapshot = await renderDetail(ENABLED_COLUMN);
    expect(
      tableRows(snapshot.root, 'Usage', ['Consumer', 'ConsumerKind', 'Reads', 'ReadBytes']),
    ).toEqual([
      ['@frames/@noemata/detectors.workflows.json#workflow_failing', 'workflow', '30', '720 MB'],
      ['@noemata', 'page', '90', '360 MB'],
    ]);
  });

  test('shows the dimensions, measures, row condition, and variants of a rollup', async () => {
    const snapshot = await renderDetail(ENABLED_ROLLUP);
    expect(definitionPairs(snapshot.root)).toEqual({
      Dimensions: "ServiceName, Route = SpanAttributes['http.route']",
      Measures: 'RequestCount, P95 = quantile(0.95)(Duration)',
      Rows: 'where IsEntrySpan',
      Variants: '5m grain, kept 30d · 1h grain, kept 400d',
    });
  });

  test('shows the expression of a stored column without an index', async () => {
    const snapshot = await renderDetail(DISABLED_COLUMN);
    expect(definitionPairs(snapshot.root)).toEqual({
      Expression: "SpanAttributes['http.route']",
      Index: 'none',
    });
  });

  test('shows the sort order and stored columns of a projection', async () => {
    const snapshot = await renderDetail(ENABLED_PROJECTION);
    expect(definitionPairs(snapshot.root)).toEqual({
      'Order by': 'TraceId, Timestamp',
      Columns: 'table columns',
    });
  });

  test('shows the SQL of an inline view and nothing for a structured inline view', async () => {
    const inlineView = (query: string | { from: string; where: string }) =>
      declaration(
        '@frames/@opentelemetry/logs/logs.resources.json',
        'errors',
        '@opentelemetry/logs',
        {
          enabled: true,
          inline_view: { name: 'error_logs', query },
        },
      );
    const text = await renderDetail(
      inlineView("SELECT * FROM otel_logs WHERE SeverityText = 'ERROR'"),
    );
    const structured = await renderDetail(
      inlineView({ from: 'otel_logs', where: "SeverityText = 'ERROR'" }),
    );
    expect({
      text: definitionPairs(text.root),
      structured: definitionPairs(structured.root),
    }).toEqual({
      text: { Query: "SELECT * FROM otel_logs WHERE SeverityText = 'ERROR'" },
      structured: {},
    });
  });

  test('shows the stored size and rows of an installed rollup without reads', async () => {
    const snapshot = await renderDetail(ENABLED_ROLLUP);
    expect(collect(snapshot.root, '@element/badge', ['title'])).toEqual(['rollup', 'published']);
    expect(collect(snapshot.root, '@element/stat', ['label'])).toEqual(['on disk', 'materialized']);
    expect(collect(snapshot.root, '@element/text', ['text'])).toEqual(
      expect.arrayContaining([
        'No statement read this resource in the selected range.',
        'No recorded plan in the selected range has a level that this resource answers.',
      ]),
    );
  });

  test('shows a disabled column whose draft differs from the served revision as not installed', async () => {
    const snapshot = await renderDetail(DISABLED_COLUMN);
    expect(collect(snapshot.root, '@element/badge', ['title'])).toEqual([
      'stored column',
      'modified',
    ]);
    expect(collect(snapshot.root, '@element/checkbox', ['title'])).toEqual(['Disabled']);
    expect(collect(snapshot.root, '@element/text', ['text'])).toContain(
      'No objects are installed. The stored size appears after publication installs the resource.',
    );
  });

  test('shows a rollup that the draft adds and one that publication has not installed', async () => {
    const added = await renderDetail(DISABLED_ROLLUP);
    expect(collect(added.root, '@element/badge', ['title'])).toEqual(['rollup', 'added']);
    const pending = await renderDetail(PENDING_ROLLUP);
    expect(collect(pending.root, '@element/checkbox', ['title'])).toEqual(['Enabled']);
    expect(collect(pending.root, '@element/stat', ['label'])).toEqual([]);
    expect(collect(pending.root, '@element/text', ['text'])).toContain(
      'No objects are installed. The stored size appears after publication installs the resource.',
    );
  });

  test('shows no stored size for a projection', async () => {
    const snapshot = await renderDetail(ENABLED_PROJECTION);
    expect(collect(snapshot.root, '@element/badge', ['title'])).toEqual([
      'projection',
      'published',
    ]);
    expect(collect(snapshot.root, '@element/stat', ['label'])).toEqual([]);
    expect(collect(snapshot.root, '@element/text', ['text'])).toContain(
      'Stored sizes are shown for stored columns and rollups.',
    );
    expect(collect(snapshot.root, '@element/text', ['text'])).toContain(
      'Reads are attributed to stored columns and rollups. Projection reads appear under their physical names in the ProjectionsRead column of noemata_queries.',
    );
    expect(collect(snapshot.root, '@element/text', ['text'])).toContain(
      'Resource analysis covers stored columns and rollups.',
    );
  });
});
