import { describe, expect, test } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import { compileOverView, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { buildView, tableBinding, parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { counted, countedExpression } from '../../testing/counted_expression.ts';
import { findSnapshotNode } from '../../testing/find_snapshot_node.ts';

interface RawKVColumn {
  label?: string;
  empty?: boolean;
  tracks?: number;
}
interface RawKVSection {
  columns: RawKVColumn[];
}

/**
 * The `@element/kv` layout: the plain section metadata (props) plus the flat,
 * column-ordered array of value nodes (children).
 */
function kvLayout(root: SnapshotNode): {
  sections: RawKVSection[];
  values: SnapshotNode[];
  titles: Record<string, SnapshotNode>;
} {
  const sections = (root.props as { sections?: RawKVSection[] }).sections ?? [];
  // Values are keyed by column (`kvValueKey`); assertions read them
  // positionally, which `Object.values` restores.
  const children = root.props!.children as
    { values?: Record<string, SnapshotNode>; titles?: Record<string, SnapshotNode> } | undefined;
  const values = Object.values(children?.values ?? {});
  return { sections, values, titles: children?.titles ?? {} };
}

/** The `@element/text` `text` prop of a value node, else `undefined`. */
function textOf(node: SnapshotNode): string | undefined {
  return node.type === '@element/text' ? (node.props as { text?: string }).text : undefined;
}

/**
 * Serialize a kv snapshot into a plain, readable structure: each column's
 * label, its rendered value (the text, or `<@element/type>` for a block),
 * and its color (when toned). Re-associates
 * the flat value nodes with the section layout by position.
 */
function serializeKv(root: SnapshotNode) {
  const { sections, values, titles } = kvLayout(root);
  let cursor = 0;
  return sections.map((section, sectionIndex) => ({
    ...(titles[sectionIndex] !== undefined && {
      title: (titles[sectionIndex].props as { text: string }).text,
    }),
    columns: section.columns.map((column) => {
      const value = values[cursor];
      cursor += 1;
      const color = (value.props as { color?: string } | undefined)?.color;
      return {
        label: column.label ?? null,
        value: textOf(value) ?? `<${value.type}>`,
        ...(column.empty === true && { empty: true }),
        ...(color !== undefined && { color }),
      };
    }),
  }));
}

describe('@block/kv', () => {
  test('threads grouped sections and columns, applying per-column format', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ ServiceName: 'checkout', Rate: 0.85, Requests: 1200 }] },
        sections: [
          { title: 'Identity', columns: ['ServiceName'] },
          {
            title: 'Traffic',
            columns: [
              { value: 'Rate', title: 'Error rate', format: 'percent' },
              { value: 'Requests' },
            ],
          },
        ],
      }),
    );

    expect(snapshot.root!.type).toBe('@element/kv');
    expect(serializeKv(snapshot.root!)).toEqual([
      { title: 'Identity', columns: [{ label: 'ServiceName', value: 'checkout' }] },
      {
        title: 'Traffic',
        columns: [
          { label: 'Error rate', value: '85%' },
          { label: 'Requests', value: '1200' },
        ],
      },
    ]);

    engine.dispose();
  });

  test('applies format to a 64-bit integer value', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Size: 86804047n }] },
        columns: [{ value: 'Size', format: 'bytes' }],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Size', value: '86.8 MB' }] },
    ]);

    engine.dispose();
  });

  test('repaints when the format expression emits a new value', async () => {
    const unit$ = new BehaviorSubject('percent');
    const engine = await createTestEngine();
    engine.getRootContext().set('unit', unit$);
    await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Rate: 0.85 }] },
        columns: [{ value: 'Rate', format: { '@expr/context_state': 'unit' } }],
      }) as never,
    );

    const value = () =>
      serializeKv(unwrapBoundary(engine.buildSnapshot().root!))[0].columns[0].value;
    expect(value()).toBe('85%');

    unit$.next('number');
    await engine.waitUntilSettled();
    expect(value()).toBe('0.85');

    engine.dispose();
  });

  test('resolves a per-column expression format, one scope per column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Rate: 0.5, Size: 1500 }] },
        // Different expression formats per column — each must resolve to its own.
        columns: [
          { value: 'Rate', format: { '@expr/literal': 'percent' } },
          { value: 'Size', format: { '@expr/literal': 'bytes' } },
        ],
      }) as never,
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      {
        columns: [
          { label: 'Rate', value: '50%' },
          { label: 'Size', value: '1.5 KB' },
        ],
      },
    ]);

    engine.dispose();
  });

  // A row label is plain text, so the title resolves in the reducer. Positional
  // per section — `@block/table` resolves its headers through the same hook.
  test('resolves an expression column title, per section', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/context', {
        extend: { measure_name: { '@expr/state': 'Error rate' } },
        block: block('@block/kv', {
          from: { '@expr/data_table': [{ Rate: 0.85, Requests: 1200 }] },
          sections: [
            {
              title: 'Traffic',
              columns: [
                {
                  value: 'Rate',
                  title: { '@expr/get_context': 'measure_name' },
                  format: 'percent',
                },
                { value: 'Requests' },
              ],
            },
          ],
        }),
      }),
    );

    expect(serializeKv(unwrapBoundary(snapshot.root!))).toEqual([
      {
        title: 'Traffic',
        columns: [
          { label: 'Error rate', value: '85%' },
          { label: 'Requests', value: '1200' },
        ],
      },
    ]);
    engine.dispose();
  });

  test('flat `columns` form yields a single untitled section', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ ServiceName: 'checkout', Rate: 0.5 }] },
        columns: ['ServiceName', { value: 'Rate', format: 'percent' }],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      {
        columns: [
          { label: 'ServiceName', value: 'checkout' },
          { label: 'Rate', value: '50%' },
        ],
      },
    ]);

    engine.dispose();
  });

  test('a column derives its label and format from what the view declares', async () => {
    const dataTable = Table.fromArrays({ Duration: [0.5] });
    const view: ParameterizedViewNode = parameterizedViewOf({
      otel_traces: {
        table: 'otel_traces',
        timestamp: q.cached.syntax.expression('Timestamp'),
        scalars: new Map([
          ['Duration', { title: 'Duration (ms)', expression: 'Duration', format: 'percent' }],
        ]),
      },
    });
    const db = createMockFrameRuntime({ view, engine: { query: async () => dataTable } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/kv': {
            from: { '@expr/query': 'SELECT Duration FROM otel_traces' },
            columns: ['Duration'],
          },
        },
      }),
    );

    // Label enriched from the binding title; value formatted with its declared format.
    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Duration (ms)', value: '50%' }] },
    ]);

    engine.dispose();
  });

  test('a template column takes the label the view declares for the column behind it', async () => {
    // `column` names a view column the query aggregated away, so the result
    // carries no stamp for it and the view answers instead.
    const dataTable = Table.fromArrays({ Host: ['web-1'], Region: ['eu'] });
    const view: ParameterizedViewNode = parameterizedViewOf({
      hosts: {
        table: 'hosts',
        scalars: new Map([
          ['HostName', { title: 'Host name', expression: 'HostName' }],
          ['Host', { title: 'Host', expression: 'Host' }],
        ]),
      },
    });
    const db = createMockFrameRuntime({ view, engine: { query: async () => dataTable } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/kv': {
            from: { '@expr/query': 'SELECT Host, Region FROM hosts' },
            columns: [{ column: 'HostName', template: '{{Host}} ({{Region}})' }],
          },
        },
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Host name', value: 'web-1 (eu)' }] },
    ]);

    engine.dispose();
  });

  test('a `value` column resolves an expression against the from row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Status: 'OK', Cost: 42 }] },
        columns: [
          { title: 'Status', value: { '@expr/get_context': 'Status' } },
          { title: 'Cost', value: { '@expr/get_context': 'Cost' }, format: { currency: 'USD' } },
        ],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      {
        columns: [
          { label: 'Status', value: 'OK' },
          { label: 'Cost', value: '$42.00' },
        ],
      },
    ]);

    engine.dispose();
  });

  test('a `template` column renders Handlebars against the from row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Host: 'web-1', Region: 'eu' }] },
        columns: [{ title: 'Instance', template: '{{Host}} ({{Region}})' }],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Instance', value: 'web-1 (eu)' }] },
    ]);

    engine.dispose();
  });

  test('`column` labels a template column by its underlying column', async () => {
    // A template/block column carries no display column of its own; `column`
    // names the one behind it, which drives the label (and, later, quick
    // actions) — here falling back to the column name, nothing being declared.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Host: 'web-1', Region: 'eu' }] },
        columns: [{ column: 'Host', template: '{{Host}} ({{Region}})' }],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Host', value: 'web-1 (eu)' }] },
    ]);

    engine.dispose();
  });

  test('conditional `color` resolves per row against the row fields', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Status: 'failed', Failing: true }] },
        columns: [
          {
            title: 'Status',
            value: { '@expr/get_context': 'Status' },
            color: {
              '@expr/case': {
                lookup: {
                  from: { '@expr/get': 'Failing' },
                  cases: { true: { '@expr/literal': 'error' } },
                  default: { '@expr/literal': 'default' },
                },
              },
            },
          },
        ],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'Status', value: 'failed', color: 'error' }] },
    ]);

    engine.dispose();
  });

  test('an empty value shows an em-dash', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ TraceId: null }] },
        columns: [{ value: 'TraceId' }],
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      { columns: [{ label: 'TraceId', value: '—', empty: true }] },
    ]);

    engine.dispose();
  });

  // The integration frames feed `from` a context-bound single-row query result
  // by name (`from: "meta"` / `"pid_now"` / `"c_now"`), the same reference form
  // `@block/stat` uses on those pages. Prove the reference resolves and the row
  // reads.
  test('resolves `from` as a context-bound single-row table reference', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            meta: { '@expr/data_table': [{ Engine: 'MergeTree', OrderBy: 'Timestamp' }] },
          },
          '@block/kv': {
            from: 'meta',
            columns: [
              { value: 'Engine', title: 'Engine' },
              { value: 'OrderBy', title: 'Order by' },
            ],
          },
        },
      }),
    );

    expect(serializeKv(snapshot.root!)).toEqual([
      {
        columns: [
          { label: 'Engine', value: 'MergeTree' },
          { label: 'Order by', value: 'Timestamp' },
        ],
      },
    ]);

    engine.dispose();
  });

  test('a bare view-table `from` pushes its single-row limit into SQL', async () => {
    // A view-table reference composes as a sub-query, so the database returns
    // one row instead of the whole table.
    const sqls: string[] = [];
    const view = buildView({
      tables: {
        events: tableBinding({
          timestamp: 'Timestamp',
          scalars: { Timestamp: 'Timestamp', name: 'name' },
        }),
      },
    });
    const db = createMockFrameRuntime({
      view,
      compileViewQuery: compileOverView(view),
      engine: {
        query: async (query) => {
          sqls.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: ['a'] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } } },
          '@block/kv': {
            from: 'events',
            columns: [{ value: 'name', title: 'Name' }],
          },
        },
      }),
    );

    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toMatch(/LIMIT 1$/);
    // The window still reaches the view CTE the limited statement reads.
    expect(sqls[0]).toMatch(/WITH events AS \(SELECT .+ WHERE Timestamp >= /);
    expect(serializeKv(unwrapBoundary(snapshot.root!))).toEqual([
      { columns: [{ label: 'Name', value: 'a' }] },
    ]);

    engine.dispose();
  });

  test('threads layout options to the element, applying defaults', async () => {
    const engine = await createTestEngine();
    const kvBlock = (options?: { direction?: 'row' | 'column'; variant?: 'plain' | 'outline' }) =>
      block('@block/kv', {
        from: { '@expr/data_table': [{ ServiceName: 'checkout' }] },
        columns: ['ServiceName'],
        ...options,
      });

    const defaulted = await renderUnwrappedAndSettle(engine, kvBlock());
    expect(defaulted.root!.props).toMatchObject({ direction: 'column', variant: 'plain' });

    const configured = await renderUnwrappedAndSettle(
      engine,
      kvBlock({ direction: 'row', variant: 'outline' }),
    );
    expect(configured.root!.props).toMatchObject({ direction: 'row', variant: 'outline' });

    engine.dispose();
  });

  test('an empty `from` record renders the authored empty state', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [] },
        empty: 'No record selected.',
        columns: ['ServiceName'],
      }),
    );

    const root = snapshot.root!;
    expect(kvLayout(root).sections).toEqual([]);
    const children = root.props!.children as { empty?: { props?: { message?: string } } };
    expect(children.empty?.props?.message).toBe('No record selected.');

    engine.dispose();
  });

  test('a block column renders as a child element with the row bound in context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Status: 'OK' }] },
        columns: [
          {
            title: 'Status',
            block: { '@block/badge': { title: { '@expr/get_context': 'Status' } } },
          },
        ],
      }),
    );

    const { sections, values } = kvLayout(snapshot.root!);
    expect(sections[0].columns).toHaveLength(1);
    expect(sections[0].columns[0].label).toBe('Status');
    // The block column resolves via @block/context → @block/badge.
    expect(values).toHaveLength(1);
    expect(values[0].type).toBe('@element/badge');

    engine.dispose();
  });

  test('a progress column spans the columns of its parts, every other column one', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Host: 'web-1', Used: 0.5 }] },
        columns: [
          { title: 'Host', value: 'Host' },
          {
            title: 'Used',
            block: { '@block/progress': { value: { '@expr/get_context': 'Used' } } },
          },
          { title: 'Tag', block: { '@block/badge': { title: 'tag' } } },
        ],
      }),
    );

    expect(kvLayout(snapshot.root!).sections[0].columns.map((column) => column.tracks)).toEqual([
      1, 3, 1,
    ]);

    engine.dispose();
  });

  test('a block column reducing to several nodes stays in its own column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': [{ Name: 'ana', City: 'lisbon' }] },
        columns: [
          { title: 'Name', value: 'Name' },
          {
            title: 'Tags',
            block: {
              '@block/foreach': {
                fragment: {
                  from: { '@expr/data_table': [{ tag: 'x' }, { tag: 'y' }] },
                  block: { '@block/badge': { title: 'tag' } },
                },
              },
            },
          },
          { title: 'City', value: 'City' },
        ],
      }),
    );

    // `@block/foreach` reduces to a multi-child `@element/fragment`. A positional
    // `values` array would inline both badges and shift `City` onto the wrong
    // label; the keyed record holds them under one column.
    const keyed = (snapshot.root!.props!.children as { values: Record<string, unknown> }).values;
    expect(Object.keys(keyed)).toEqual(['v0', 'v1', 'v2']);
    expect((keyed['v1'] as SnapshotNode[]).map((node) => node.type)).toEqual([
      '@element/badge',
      '@element/badge',
    ]);
    expect((keyed['v2'] as SnapshotNode).props).toMatchObject({ text: 'lisbon' });

    engine.dispose();
  });

  test('a refreshed record reaches column expressions without creating them again', async () => {
    const tracked = countedExpression();
    const record$ = new BehaviorSubject([{ Rate: 0.5, Name: 'checkout' }]);
    const engine = await createTestEngine(undefined, { '@expr/counted': tracked.type });
    engine.getRootContext().set('record', record$);
    await renderUnwrappedAndSettle(
      engine,
      block('@block/kv', {
        from: { '@expr/data_table': { '@expr/get_context': 'record' } },
        columns: [
          { title: 'Rate', value: counted({ '@expr/get_context': 'Rate' }) },
          { title: 'Name', block: { '@block/text': { text: { '@expr/get_context': 'Name' } } } },
        ],
      }) as never,
    );
    // The scalar column's text, and the text the block column renders.
    const texts = () =>
      kvLayout(unwrapBoundary(engine.buildSnapshot().root!)).values.map((value) =>
        textOf(findSnapshotNode(value, '@element/text')!),
      );
    expect(texts()).toEqual(['0.5', 'checkout']);

    record$.next([{ Rate: 0.9, Name: 'cart' }]);
    await engine.waitUntilSettled();

    expect(texts()).toEqual(['0.9', 'cart']);
    expect(tracked.log).toEqual({ created: 1, subscribed: 1 });

    engine.dispose();
  });

  const payloadCase = {
    '@expr/case': {
      lookup: {
        from: { '@expr/get': 'content_type' },
        cases: {
          'application/json': { '@expr/json_parse': { from: { '@expr/get_context': 'payload' } } },
        },
        default: { '@expr/get_context': 'payload' },
      },
    },
  };

  test.each([
    { kind: 'value', column: { title: 'Payload', value: payloadCase } },
    {
      kind: 'block',
      column: { title: 'Payload', block: { '@block/text': { text: payloadCase } } },
    },
  ])(
    'a refreshed record selects the case branch of its new fields before a $kind column reads them',
    async ({ column }) => {
      const record$ = new BehaviorSubject<Record<string, unknown>[]>([
        { payload: '42', content_type: 'application/json' },
      ]);
      const engine = await createTestEngine();
      engine.getRootContext().set('record', record$);
      await renderUnwrappedAndSettle(
        engine,
        block('@block/kv', {
          from: { '@expr/data_table': { '@expr/get_context': 'record' } },
          columns: [column],
        }) as never,
      );
      const rendered = () => {
        const snapshot = engine.buildSnapshot();
        return {
          texts: kvLayout(unwrapBoundary(snapshot.root!)).values.map((value) =>
            textOf(findSnapshotNode(value, '@element/text')!),
          ),
          errorCount: snapshot.errorCount,
        };
      };
      const first = rendered();

      record$.next([{ payload: 'plain text', content_type: 'text/plain' }]);
      await engine.waitUntilSettled();

      expect({ first, second: rendered() }).toEqual({
        first: { texts: ['42'], errorCount: 0 },
        second: { texts: ['plain text'], errorCount: 0 },
      });
      engine.dispose();
    },
  );
});
