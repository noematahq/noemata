import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, config, map, Subject, switchAll, switchMap, timer } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import { type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import type {
  CellFilterAction,
  CellFilterTarget,
  ElementTableColumns,
  ElementTableSort,
} from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import type { BlockTableInput } from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import {
  bindMockStatement,
  COMPILE_AGAINST_VIEW,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';
import { buildView, tableBinding, parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import contextReducer from '../context/context_reducer.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { FILTER_CONTEXT_KEY, createFilterAPI } from '../../../runtime/filter_context.ts';
import { counted, countedExpression } from '../../testing/counted_expression.ts';

/** Wrap a block so its cells have a FilterContext to push a frame-wide filter into. */
function withFilterContext(inner: Block): Block {
  return { '@block/filter_context': { block: inner } };
}

/**
 * Summarize a snapshot's per-cell filter targets to `{ value, filter, exclude }`
 * where each action reads `frame:<col> <op>` (a frame-wide FilterContext push)
 * or `table:<label>` (a table-local predicate) — a readable stand-in for the
 * pre-resolved actions' scope + label, without asserting on the opaque
 * predicate node.
 */
function serializeCellFilters(
  root: SnapshotNode,
): Array<Array<{ value: unknown; filter: string; exclude: string } | null>> | undefined {
  const cellFilters = (root.props as { cellFilters?: (CellFilterTarget | null)[][] }).cellFilters;
  if (!cellFilters) {
    return undefined;
  }
  const summarize = (action: CellFilterAction): string =>
    'frame' in action
      ? `frame:${action.frame.column} ${action.frame.operator} [${(action.frame.tables ?? []).join(',')}]`
      : `table:${action.table.label}`;
  return cellFilters.map((cellRow) =>
    cellRow.map((cell) =>
      cell === null
        ? null
        : { value: cell.value, filter: summarize(cell.filter), exclude: summarize(cell.exclude) },
    ),
  );
}

/**
 * Helper: extract the structured children from a table snapshot.
 * Returns the header, rows, detail, and pagination as SnapshotNode
 * shapes.
 *
 * The snapshot builder strips `null` values from record children, so
 * `detail` and `pagination` may be absent entirely when not set —
 * this helper normalizes that absence to `null` for ergonomic
 * assertions.
 */
function tableChildren(root: SnapshotNode): {
  header: SnapshotNode[];
  rows: SnapshotNode[][];
  detail: SnapshotNode | null;
  pagination: SnapshotNode | null;
} {
  const children = root.props!.children as {
    header: SnapshotNode[];
    rows: Array<Record<string, SnapshotNode>>;
    detail?: SnapshotNode | null;
    pagination?: SnapshotNode | null;
  };
  return {
    header: children.header,
    // Rows are keyed by column (`tableCellKey`); assertions read them
    // positionally, which `Object.values` restores.
    rows: children.rows.map((row) => Object.values(row)),
    detail: children.detail ?? null,
    pagination: children.pagination ?? null,
  };
}

/** The `sort` affordance on a table snapshot, or `undefined`. */
function tableSort(root: SnapshotNode): ElementTableSort | undefined {
  return (root.props as { sort?: ElementTableSort }).sort;
}

/** Read the pagination control's current page index from a snapshot. */
function paginationPage(snapshot: { root: SnapshotNode | null }): number {
  const root = unwrapBoundary(snapshot.root!);
  const pagination = (root.props!.children as { pagination: SnapshotNode }).pagination;
  return (pagination.props as { page: number }).page;
}

/** N distinguishable inline rows: `r0`, `r1`, … — for real in-memory paging. */
function inlineRows(n: number): Array<{ name: string }> {
  return Array.from({ length: n }, (_, i) => ({ name: `r${i}` }));
}

describe('@block/table', () => {
  test('renders table with value columns and inline rows', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Age', value: 'age' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'Alice', age: 30 },
            { name: 'Bob', age: 25 },
          ],
        },
      }),
    );

    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');

    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(2);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveLength(2);
    expect(rows[1]).toHaveLength(2);

    expect(header[0].type).toBe('@element/text');
    expect(header[0].props).toMatchObject({ text: 'Name', title: 'Name' });
    expect(header[1].props).toMatchObject({ text: 'Age' });

    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });
    expect(rows[0][1].props).toMatchObject({ text: '30' });
    expect(rows[1][0].props).toMatchObject({ text: 'Bob' });
    expect(rows[1][1].props).toMatchObject({ text: '25' });

    engine.dispose();
  });

  test('a column description and a `@block/text` title render in the header', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name', description: 'Who it is' },
          {
            title: { '@block/text': { text: 'Age', weight: 'bold' } },
            value: 'age',
            description: 'In years',
          },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
      }),
    );

    const { header } = tableChildren(snapshot.root!);
    const tooltip = (node: SnapshotNode) =>
      (node.props!.children as { description: SnapshotNode }).description.props;
    expect(header.map((node) => [node.props!.text, node.props!.weight, tooltip(node)])).toEqual([
      ['Name', undefined, { content: 'Who it is', size: 'sm' }],
      ['Age', 'bold', { content: 'In years', size: 'sm' }],
    ]);
    engine.dispose();
  });

  test('a progress column spans the columns of its parts, every other column one', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Share', '@block/progress': { value: { '@expr/get': 'share' } } },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', share: 0.5 }] },
      }),
    );

    expect(snapshot.root!.props).toMatchObject({ columnTracks: [1, 3] });

    engine.dispose();
  });

  test('emits cellFilters for string columns; skips non-string', async () => {
    // `name` is string → filterable on its own value; `age` is numeric, so under
    // the auto default it stays `null`. Without a FilterContext the actions are
    // table-local (`table:`).
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Age', value: 'age' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'Alice', age: 30 },
            { name: 'Bob', age: 25 },
          ],
        },
      }),
    );

    expect(serializeCellFilters(snapshot.root!)).toEqual([
      [{ value: 'Alice', filter: 'table:Name = Alice', exclude: 'table:Name ≠ Alice' }, null],
      [{ value: 'Bob', filter: 'table:Name = Bob', exclude: 'table:Name ≠ Bob' }, null],
    ]);

    engine.dispose();
  });

  /**
   * A frame-wide predicate folds into the tables it names, so the action carries
   * exactly the view tables that resolve the column. A column no view table has
   * stays table-local — it can't fold frame-wide at all.
   */
  test('scopes a frame-wide cell filter to the tables that carry the column', async () => {
    const columns = vi.fn(
      async (table: string) => new Set(table === 'traces' ? ['ServiceName'] : ['PartName']),
    );
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        traces: { table: 'traces', scalars: new Map() },
        parts: { table: 'parts', scalars: new Map() },
      }),
      metadata: {
        columnNames: columns,
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      withFilterContext(
        block('@block/table', {
          columns: [
            { title: 'Service', value: 'ServiceName' },
            { title: 'Alias', value: 'Alias' },
          ],
          from: { '@expr/data_table': [{ ServiceName: 'web', Alias: 'a' }] },
        }),
      ),
    );

    expect(columns).not.toHaveBeenCalled();
    const props = snapshot.root!.props as {
      onFilterMenuOpenChange: (open: boolean) => void;
      filtersPending: boolean;
    };
    expect(props.filtersPending).toBe(true);
    props.onFilterMenuOpenChange(true);
    await engine.waitUntilSettled();
    expect(columns.mock.calls.map(([table]) => table)).toEqual(['traces', 'parts']);
    const opened = unwrapBoundary(engine.buildSnapshot().root!);
    expect(opened.props!.filtersPending).toBe(false);
    expect(serializeCellFilters(opened)).toEqual([
      [
        {
          value: 'web',
          filter: 'frame:ServiceName eq [traces]',
          exclude: 'frame:ServiceName neq [traces]',
        },
        { value: 'a', filter: 'table:Alias = a', exclude: 'table:Alias ≠ a' },
      ],
    ]);

    engine.dispose();
  });

  test('a filter pill is named after the column the predicate targets', async () => {
    // The cell shows `Alias`; the predicate targets `Workspace`, which the query
    // never projected. Naming the pill after the header would label a filter on
    // one column with another column's name.
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: {
          table: 'spans',
          scalars: new Map([['Workspace', { title: 'Workspace name', expression: 'Workspace' }]]),
        },
      }),
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ value: 'Alias', column: 'Workspace' }],
        from: { '@expr/data_table': [{ Alias: 'a' }] },
      }),
    );

    expect(serializeCellFilters(snapshot.root!)).toEqual([
      [
        {
          value: 'a',
          filter: 'table:Workspace name = a',
          exclude: 'table:Workspace name ≠ a',
        },
      ],
    ]);

    engine.dispose();
  });

  test('omits cellFilters when no column is filterable', async () => {
    // A numeric-only column: auto leaves it unfilterable, so no target is emitted.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Age', value: 'age' }],
        from: { '@expr/data_table': [{ age: 30 }] },
      }),
    );

    expect(serializeCellFilters(snapshot.root!)).toBeUndefined();

    engine.dispose();
  });

  test('a computed `value` is projected into the query and read back under its alias', async () => {
    // The first pass runs `from` as authored; its column names show which
    // values are already columns, and the rest are appended by a re-query
    // selecting each under its alias — the SQL text, or an authored `id` — so
    // the cell reads an output column like any other, and the header sorts by
    // that alias.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Next year', value: 'age + 1' },
          { title: 'Decade', value: 'age - 10', id: 'decade' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'Alice', age: 30 },
            { name: 'Bob', age: 25 },
          ],
        },
        sort: {},
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows.map((row) => row.map((cell) => (cell.props as { text: string }).text))).toEqual([
      ['Alice', '31', '20'],
      ['Bob', '26', '15'],
    ]);
    expect(tableSort(snapshot.root!)!.columns).toEqual(['name', 'age + 1', 'decade']);

    engine.dispose();
  });

  test('a `value` naming a result column reads it, whatever its spelling', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Pod', value: 'Pod Name' }],
        from: { '@expr/data_table': [{ 'Pod Name': 'a' }, { 'Pod Name': 'b' }] },
        sort: {},
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows.map((row) => (row[0].props as { text: string }).text)).toEqual(['a', 'b']);
    expect(tableSort(snapshot.root!)!.columns).toEqual(['Pod Name']);

    engine.dispose();
  });

  test('a string `subtitle` reads a second row column into the cell', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Service', value: 'name', subtitle: 'owner' },
          { title: 'Latency', value: 'latency' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'api-gateway', owner: 'Platform team', latency: 182 },
            { name: 'database', owner: 'Data team', latency: 22 },
          ],
        },
      }),
    );

    const root = snapshot.root!;
    expect((root.props as { rowHeight: string }).rowHeight).toBe('1.5');

    const { rows } = tableChildren(root);
    expect(rows[0][0].props).toMatchObject({ text: 'api-gateway', subtitle: 'Platform team' });
    expect(rows[0][1].props).toMatchObject({ text: '182' });
    expect(rows[0][1].props).not.toHaveProperty('subtitle');
    expect(rows[1][0].props).toMatchObject({ text: 'database', subtitle: 'Data team' });

    engine.dispose();
  });

  test('a composed `from` runs as authored first, then re-queries with the missing values', async () => {
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          const sql = toFragmentObject(query).sql.replace(/\s+/g, ' ');
          sqls.push(sql);
          const projected = sql.includes('AS');
          return Table.fromArrays({
            name: ['a', 'b'],
            ...(projected && { upper: ['A', 'B'] }),
            ...(sql.includes('count()') && { __total: [2, 2] }),
          });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [
              { title: 'Name', value: 'name' },
              { title: 'Upper', value: 'upper(name)', id: 'upper' },
            ],
            from: { query: 'SELECT name FROM events' },
          },
        },
      }),
    );

    const { rows } = tableChildren(unwrapBoundary(snapshot.root!));
    expect(rows.map((row) => row.map((cell) => (cell.props as { text: string }).text))).toEqual([
      ['a', 'A'],
      ['b', 'B'],
    ]);
    // The slice queries: one as authored, then one selecting the computed value.
    const slices = sqls.filter((sql) => !sql.includes('count()'));
    expect(slices.some((sql) => !sql.includes('upper(name)'))).toBe(true);
    expect(slices.at(-1)).toMatch(/upper\(name\) AS upper/);

    engine.dispose();
  });

  test('`columnWidths` fits a text column to its values, between the floor and the cap', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Id', value: 'id' },
          { title: 'Service', value: 'name' },
          { title: 'Command', value: 'command' },
        ],
        from: {
          '@expr/data_table': [
            { id: 1, name: 'api-gateway', command: 'x'.repeat(200) },
            { id: 2, name: 'database', command: 'ls' },
          ],
        },
      }),
    );

    // Id uses the 6ch minimum. Service fits its longest value. Command uses the 48ch maximum.
    expect(snapshot.root!.props).toMatchObject({ columnWidths: [6, 12, 48] });

    engine.dispose();
  });

  test('a value that may be cut off by its column gets a `title` with the full text', async () => {
    const engine = await createTestEngine();
    const longCommand = 'x'.repeat(200);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Command', value: 'command' }],
        from: { '@expr/data_table': [{ command: longCommand }, { command: 'ls' }] },
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0][0].props).toMatchObject({ title: longCommand });
    expect(rows[1][0].props).not.toHaveProperty('title');

    engine.dispose();
  });

  test('an empty `subtitle` value leaves the subtitle out of the cell', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Service', value: 'name', subtitle: 'owner' }],
        from: {
          '@expr/data_table': [
            { name: 'api-gateway', owner: 'Platform team' },
            { name: 'database', owner: '' },
          ],
        },
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0][0].props).toMatchObject({ subtitle: 'Platform team' });
    expect(rows[1][0].props).toMatchObject({ text: 'database' });
    expect(rows[1][0].props).not.toHaveProperty('subtitle');

    engine.dispose();
  });

  test('a computed `subtitle` is projected under the column alias', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          {
            title: 'Service',
            value: 'name',
            subtitle: "if(latency > 100, 'slow', 'fast')",
          },
        ],
        from: {
          '@expr/data_table': [
            { name: 'api-gateway', latency: 182 },
            { name: 'database', latency: 22 },
          ],
        },
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0][0].props).toMatchObject({ text: 'api-gateway', subtitle: 'slow' });
    expect(rows[1][0].props).toMatchObject({ text: 'database', subtitle: 'fast' });

    engine.dispose();
  });

  test('`background_color` emits per-row cell backgrounds; absent otherwise', async () => {
    const engine = await createTestEngine();
    const withBg = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          {
            title: 'Level',
            value: 'level',
            background_color: {
              '@expr/case': {
                lookup: {
                  from: { '@expr/get': 'level' },
                  cases: { high: 'error', medium: 'warning', low: 'success' },
                  default: 'default',
                },
              },
            },
          },
        ],
        from: {
          '@expr/data_table': [
            { name: 'a', level: 'high' },
            { name: 'b', level: 'medium' },
            { name: 'c', level: 'low' },
          ],
        },
      }),
    );

    expect((withBg.root!.props as { cellBackgrounds: unknown }).cellBackgrounds).toEqual([
      [undefined, 'error'],
      [undefined, 'warning'],
      [undefined, 'success'],
    ]);

    const plain = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'a' }] },
      }),
    );
    expect(plain.root!.props).not.toHaveProperty('cellBackgrounds');

    engine.dispose();
  });

  test('block-level `background_color` tints every cell in a row; a column overrides for its cell', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          {
            title: 'Level',
            value: 'level',
            background_color: {
              '@expr/case': {
                lookup: {
                  from: { '@expr/get': 'level' },
                  cases: { high: 'error' },
                  default: 'muted',
                },
              },
            },
          },
        ],
        from: {
          '@expr/data_table': [
            { name: 'a', level: 'high' },
            { name: 'b', level: 'medium' },
            { name: 'c', level: 'low' },
          ],
        },
        background_color:
          "multiIf(level = 'high', 'error', level = 'medium', 'warning', level = 'low', 'success', 'default')",
      }),
    );

    // Row-level tint fills the Name column (no cell-level bg); the Level
    // column's own `background_color` wins for its cell.
    expect((snapshot.root!.props as { cellBackgrounds: unknown }).cellBackgrounds).toEqual([
      ['error', 'error'],
      ['warning', 'muted'],
      ['success', 'muted'],
    ]);

    engine.dispose();
  });

  test('a row whose block-level `background_color` value does not name a tone renders no tint and warns once', async () => {
    const engine = await createTestEngine();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Three rows resolve to `not-a-tone`; only the first triggers a warn.
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [{ title: 'Name', value: 'name' }],
          from: {
            '@expr/data_table': [
              { name: 'a', level: 'high' },
              { name: 'b', level: 'medium' },
              { name: 'c', level: 'low' },
            ],
          },
          background_color: "multiIf(level = 'high', 'error', 'not-a-tone')",
        }),
      );

      expect((snapshot.root!.props as { cellBackgrounds: unknown }).cellBackgrounds).toEqual([
        ['error'],
        [undefined],
        [undefined],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain('"not-a-tone"');
    } finally {
      warn.mockRestore();
      engine.dispose();
    }
  });

  test('`row_height: "auto"` picks "1" when no column has a subtitle', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );

    expect((snapshot.root!.props as { rowHeight: string }).rowHeight).toBe('1');

    engine.dispose();
  });

  test('an explicit `row_height` overrides the auto pick', async () => {
    const engine = await createTestEngine();
    const forced = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        row_height: '1.5',
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );
    expect((forced.root!.props as { rowHeight: string }).rowHeight).toBe('1.5');

    const suppressed = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        row_height: '1',
        columns: [{ title: 'Name', value: 'name', subtitle: 'owner' }],
        from: { '@expr/data_table': [{ name: 'Alice', owner: 'Platform team' }] },
      }),
    );
    // A forced `'1'` leaves no room for the subtitle line, so the reducer
    // drops it from the emitted cell rather than clipping it.
    expect((suppressed.root!.props as { rowHeight: string }).rowHeight).toBe('1');
    const { rows } = tableChildren(suppressed.root!);
    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });
    expect(rows[0][0].props).not.toHaveProperty('subtitle');

    engine.dispose();
  });

  test('an explicit `column` opts a numeric column into the quick menu', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Age', value: 'age', column: 'age' },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
      }),
    );

    // `age` (numeric, skipped by the auto default) is opted in by naming
    // itself as `column` → filterable on its own value.
    expect(serializeCellFilters(snapshot.root!)).toEqual([
      [
        { value: 'Alice', filter: 'table:Name = Alice', exclude: 'table:Name ≠ Alice' },
        { value: 30, filter: 'table:Age = 30', exclude: 'table:Age ≠ 30' },
      ],
    ]);

    engine.dispose();
  });

  test('`column` naming an unfilterable-type output column yields no filter, not a redirect', async () => {
    // `when` IS in the output but a temporal type has no safe equality
    // binding — the column must end up unfilterable rather than misread as an
    // outside-the-output redirect that would inject the displayed cell value.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name', column: 'when' }],
        from: { '@expr/data_table': [{ name: 'Alice', when: new Date('2026-01-01T00:00:00Z') }] },
      }),
    );

    expect(serializeCellFilters(snapshot.root!)).toBeUndefined();

    engine.dispose();
  });

  test('`column` redirects the predicate when it names a column outside the output', async () => {
    // Display an aggregate-style alias but target the (view) column behind it:
    // `other` isn't in the table's output, so the displayed cell value stands
    // in for it and the predicate targets `other`.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name', column: 'other' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );

    // The chip label reads the column title; the predicate targets `other`.
    expect(serializeCellFilters(snapshot.root!)).toEqual([
      [{ value: 'Alice', filter: 'table:Name = Alice', exclude: 'table:Name ≠ Alice' }],
    ]);

    engine.dispose();
  });

  test('a block column with `column` filters on the row value of that column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          {
            title: 'Share',
            column: 'share',
            block: { '@block/progress': { value: { '@expr/get_context': 'share' } } },
          },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', share: 0.4 }] },
      }),
    );

    // The block cell has no scalar of its own — the injected value is the
    // row's value for `column`.
    expect(serializeCellFilters(snapshot.root!)).toEqual([
      [
        { value: 'Alice', filter: 'table:Name = Alice', exclude: 'table:Name ≠ Alice' },
        { value: 0.4, filter: 'table:Share = 0.4', exclude: 'table:Share ≠ 0.4' },
      ],
    ]);

    engine.dispose();
  });

  test('renders empty table', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'X', value: 'x' }],
        from: { '@expr/data_table': [] },
      }),
    );

    const root = snapshot.root!;
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(1);
    expect(rows).toEqual([]);

    engine.dispose();
  });

  test('string column shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: ['name', 'age'],
          from: {
            '@expr/data_table': [{ name: 'Alice', age: 30 }],
          },
        },
      }),
    );

    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');

    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(2);
    expect(header[0].props).toMatchObject({ text: 'name' });
    expect(header[1].props).toMatchObject({ text: 'age' });
    expect(rows).toHaveLength(1);

    engine.dispose();
  });

  test('repaints when the format expression emits a new value', async () => {
    // The point of an expressible format is that it can change. The resolved
    // value reaches the cell through a memo, so it has to be a dependency of it.
    const unit$ = new BehaviorSubject('percent');
    const engine = await createTestEngine();
    engine.getRootContext().set('unit', unit$);
    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [{ title: 'Rate', value: 'val', format: { '@expr/context_state': 'unit' } }],
          from: { '@expr/data_table': [{ val: 0.85 }] },
        },
      }) as never,
    );

    const cellText = () =>
      (
        tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).rows[0][0].props as {
          text: string;
        }
      ).text;
    expect(cellText()).toBe('85%');

    unit$.next('number');
    await engine.waitUntilSettled();
    expect(cellText()).toBe('0.85');

    engine.dispose();
  });

  test('resolves a per-column expression format, one scope per column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          // Two columns with different expression formats: each has to resolve
          // to its own, which is what the per-position hook scopes buy.
          columns: [
            { title: 'Rate', value: 'rate', format: { '@expr/literal': 'percent' } },
            { title: 'Size', value: 'size', format: { '@expr/literal': 'bytes' } },
          ],
          from: { '@expr/data_table': [{ rate: 0.85, size: 1500 }] },
        },
      }) as never,
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0][0].props).toMatchObject({ text: '85%' });
    expect(rows[0][1].props).toMatchObject({ text: '1.5 KB' });

    engine.dispose();
  });

  test('applies format to numeric columns', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [{ title: 'Rate', value: 'val', format: 'percent' }],
          from: { '@expr/data_table': [{ val: 0.85 }] },
        },
      }),
    );

    const root = snapshot.root!;
    const { rows } = tableChildren(root);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(1);
    // Percent formatter: 0.85 → "85%"
    expect(rows[0][0].props).toMatchObject({ text: '85%' });

    engine.dispose();
  });

  test('applies format to 64-bit integer columns and prints unformatted ones exactly', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            { title: 'Size', value: 'size', format: 'bytes' },
            { title: 'Id', value: 'id' },
          ],
          from: { '@expr/data_table': [{ size: 86804047n, id: 9007199254740993n }] },
        },
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0].map((cell) => cell.props)).toMatchObject([
      { text: '86.8 MB' },
      { text: '9007199254740993' },
    ]);

    engine.dispose();
  });

  test('value column color resolves per row against the row fields', async () => {
    const errors: unknown[] = [];
    const engine = await createTestEngine(undefined, undefined, (e) => errors.push(e));
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          {
            title: 'Rate',
            value: 'rate',
            color: {
              '@expr/case': {
                lookup: {
                  from: { '@expr/get': 'high' },
                  cases: { true: { '@expr/literal': 'error' } },
                  default: { '@expr/literal': 'default' },
                },
              },
            },
          },
          { title: 'Name', value: 'name' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'checkout', rate: 0.9, high: true },
            { name: 'cart', rate: 0.1, high: false },
          ],
        },
      }),
    );

    expect(errors).toEqual([]);
    const { rows } = tableChildren(snapshot.root!);
    expect(rows).toHaveLength(2);
    expect(rows[0][0].props).toMatchObject({ text: '0.9', color: 'error' });
    expect(rows[1][0].props).toMatchObject({ text: '0.1', color: 'default' });
    // A column without a `color` doesn't grow one.
    expect((rows[0][1].props as { color?: string }).color).toBeUndefined();
    expect((rows[1][1].props as { color?: string }).color).toBeUndefined();

    engine.dispose();
  });

  test('a literal value column color applies to every row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Rate', value: 'rate', color: 'warning' }],
        from: { '@expr/data_table': [{ rate: 0.9 }, { rate: 0.1 }] },
      }),
    );

    const { rows } = tableChildren(snapshot.root!);
    expect(rows[0][0].props).toMatchObject({ text: '0.9', color: 'warning' });
    expect(rows[1][0].props).toMatchObject({ text: '0.1', color: 'warning' });

    engine.dispose();
  });

  test('renders template columns with row bindings', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [{ title: 'Greeting', template: 'Hello, {{name}}!' }],
          from: {
            '@expr/data_table': [{ name: 'Alice' }],
          },
        },
      }),
    );

    const root = snapshot.root!;
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(1);
    expect(rows[0][0].type).toBe('@element/text');
    expect(rows[0][0].props).toMatchObject({ text: 'Hello, Alice!' });

    engine.dispose();
  });

  test('settles on an empty result with per-row fan-out columns', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            { title: 'Greeting', template: 'Hello, {{name}}!' },
            { title: 'Name', value: 'name' },
            { title: 'Tone', value: 'name', color: { '@expr/literal': 'warning' as const } },
          ],
          from: { '@expr/data_table': [] },
        },
      }),
    );

    const root = snapshot.root!;
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(3);
    expect(rows).toEqual([]);

    engine.dispose();
  });

  test('settles on an empty result with no columns', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [],
          from: { '@expr/data_table': [] },
        },
      }),
    );

    const { header, rows } = tableChildren(snapshot.root!);
    expect(header).toEqual([]);
    expect(rows).toEqual([]);

    engine.dispose();
  });

  test('renders custom block columns with row context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            {
              title: 'Status',
              block: { '@block/badge': { title: { '@expr/get_context': 'status' } } },
            },
          ],
          from: { '@expr/data_table': [{ status: 'OK' }] },
        },
      }),
    );

    const root = snapshot.root!;
    const { rows } = tableChildren(root);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(1);
    // Block column resolves via @block/context → @block/badge
    expect(rows[0][0].type).toBe('@element/badge');

    engine.dispose();
  });

  test('a block column reducing to several nodes stays in its own column', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            { title: 'Name', value: 'name' },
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
            { title: 'City', value: 'city' },
          ],
          from: { '@expr/data_table': [{ name: 'ana', city: 'lisbon' }] },
        },
      }),
    );

    // `@block/foreach` reduces to a multi-child `@element/fragment`. A positional
    // row would inline both badges as sibling cells and push `City` out of
    // alignment with its header; the keyed row holds them under one column.
    const children = snapshot.root!.props!.children as {
      header: SnapshotNode[];
      rows: Array<Record<string, SnapshotNode | SnapshotNode[]>>;
    };
    const row = children.rows[0];
    expect(Object.keys(row)).toEqual(['c0', 'c1', 'c2']);
    expect(Object.keys(row)).toHaveLength(children.header.length);
    expect((row['c1'] as SnapshotNode[]).map((node) => node.type)).toEqual([
      '@element/badge',
      '@element/badge',
    ]);
    expect((row['c2'] as SnapshotNode).props).toMatchObject({ text: 'lisbon' });

    engine.dispose();
  });

  test('row bindings override existing context values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            name: { '@expr/literal': 'SHOULD_BE_OVERRIDDEN' },
          },
          '@block/table': {
            columns: [{ title: 'Name', template: '{{name}}' }],
            from: {
              '@expr/data_table': [{ name: 'Alice' }],
            },
          },
        },
      }),
    );

    const root = snapshot.root!;
    const { rows } = tableChildren(root);
    expect(rows).toHaveLength(1);
    // Row binding 'name' = 'Alice' should override context 'name'
    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });

    engine.dispose();
  });

  test('range query derives columns from Table', async () => {
    const dataTable = Table.fromArrays({
      Timestamp: [1, 2],
      ServiceName: ['svc-a', 'svc-b'],
    });

    const db = createMockFrameRuntime({
      engine: { query: async () => dataTable },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } },
          },
          '@block/table': {
            from: { '@expr/query': 'SELECT * FROM logs' },
          },
        },
      }),
    );

    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(2);
    expect(rows).toHaveLength(2);

    engine.dispose();
  });

  test('string `from` resolves a context-bound table by name', async () => {
    // Regression: a bare string `from` names a table / CTE / context-bound
    // query result (matching @block/plot, @block/waterfall and @block/stat).
    // It used to be wrapped as `@expr/literal`, routed through the inline-from
    // overlay, and rejected at resolution ("Context key '__inline_from'
    // resolved to unsupported type for table reference: string").
    const errors: unknown[] = [];
    const engine = await createTestEngine(undefined, undefined, (e) => errors.push(e));
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            spans: {
              '@expr/data_table': [
                { SpanId: 'a', SpanName: 'root' },
                { SpanId: 'b', SpanName: 'child' },
              ],
            },
          },
          '@block/table': {
            from: 'spans',
            columns: [{ title: 'Span', value: 'SpanName' }],
          },
        },
      }),
    );

    expect(errors).toEqual([]);
    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(1);
    expect(header[0].props).toMatchObject({ text: 'Span' });
    expect(rows).toHaveLength(2);
    expect(rows[0][0].props).toMatchObject({ text: 'root' });
    expect(rows[1][0].props).toMatchObject({ text: 'child' });

    engine.dispose();
  });

  test('columns-only resolves binding metadata from the view', async () => {
    const dataTable = Table.fromArrays({
      Duration: [100, 200],
    });

    const view: ParameterizedViewNode = parameterizedViewOf({
      otel_traces: {
        table: 'otel_traces',
        timestamp: q.cached.syntax.expression('Timestamp'),
        scalars: new Map([
          ['Duration', { title: 'Duration (ms)', expression: 'Duration', format: 'percent' }],
        ]),
      },
    });

    const db = createMockFrameRuntime({
      view,
      engine: { query: async () => dataTable },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } },
          },
          '@block/table': {
            columns: ['Duration'],
            from: { '@expr/query': 'SELECT Duration FROM otel_traces' },
          },
        },
      }),
    );

    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');
    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(1);
    // Title enriched from what the view declares for the column
    expect(header[0].props).toMatchObject({ text: 'Duration (ms)' });
    expect(rows).toHaveLength(2);
    // …and the declared format renders the cells.
    expect(rows.map(([cell]) => cell.props)).toMatchObject([
      { text: '10000%' },
      { text: '20000%' },
    ]);

    engine.dispose();
  });

  test('an authored title and format win over the declared ones', async () => {
    const dataTable = Table.fromArrays({ Duration: [0.5] });
    const view: ParameterizedViewNode = parameterizedViewOf({
      otel_traces: {
        table: 'otel_traces',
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
          '@block/table': {
            columns: [{ value: 'Duration', title: 'Elapsed', format: 'number' }],
            from: { '@expr/query': 'SELECT Duration FROM otel_traces' },
          },
        },
      }),
    );

    const { header, rows } = tableChildren(snapshot.root!);
    expect(header[0].props).toMatchObject({ text: 'Elapsed' });
    expect(rows[0][0].props).toMatchObject({ text: '0.5' });

    engine.dispose();
  });

  test('presentation comes from the displayed column, not the filter target', async () => {
    // `column` names the view column the cell filters on, which the query need
    // not project at all; the format has to describe the value on screen.
    const dataTable = Table.fromArrays({ Elapsed: [0.5], ServiceName: ['checkout'] });
    const view: ParameterizedViewNode = parameterizedViewOf({
      otel_traces: {
        table: 'otel_traces',
        scalars: new Map([
          ['Elapsed', { title: 'Elapsed', expression: 'Elapsed', format: 'percent' }],
          ['Duration', { title: 'Duration', expression: 'Duration', format: 'bytes' }],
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
          '@block/table': {
            columns: [{ value: 'Elapsed', column: 'Duration' }],
            from: { '@expr/query': 'SELECT Elapsed, ServiceName FROM otel_traces' },
          },
        },
      }),
    );

    const { header, rows } = tableChildren(snapshot.root!);
    expect(header[0].props).toMatchObject({ text: 'Elapsed' });
    expect(rows[0][0].props).toMatchObject({ text: '50%' });

    engine.dispose();
  });

  test('mixed column types render correctly', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            'name',
            { title: 'Age', value: 'age' },
            { title: 'Greeting', template: 'Hi {{name}}' },
            {
              title: 'Actions',
              block: { '@block/text': { text: { '@expr/get_context': 'name' } } },
            },
          ],
          from: {
            '@expr/data_table': [{ name: 'Alice', age: 30 }],
          },
        },
      }),
    );

    const root = snapshot.root!;
    expect(root.type).toBe('@element/table');

    const { header, rows } = tableChildren(root);
    expect(header).toHaveLength(4);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(4);

    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });
    expect(rows[0][1].props).toMatchObject({ text: '30' });
    expect(rows[0][2].props).toMatchObject({ text: 'Hi Alice' });
    expect(rows[0][3].props).toMatchObject({ text: 'Alice' });

    engine.dispose();
  });

  test('re-render: derived columns → explicit columns + inline rows', async () => {
    const engine = await createTestEngine();

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          // No `columns` → derived from the resolved table.
          from: { '@expr/data_table': [{ Timestamp: 1, ServiceName: 'svc-a' }] },
        },
      }),
    );

    let root = unwrapBoundary(engine.buildSnapshot().root!);
    expect(root.type).toBe('@element/table');
    let { header } = tableChildren(root);
    expect(header).toHaveLength(2);

    engine.render(
      block({
        '@block/table': {
          columns: [{ title: 'Name', value: 'name' }],
          from: { '@expr/data_table': [{ name: 'Bob' }] },
        },
      }),
    );
    await engine.waitUntilSettled();

    root = unwrapBoundary(engine.buildSnapshot().root!);
    expect(root.type).toBe('@element/table');
    ({ header } = tableChildren(root));
    expect(header).toHaveLength(1);
    expect(header[0].props).toMatchObject({ text: 'Name', title: 'Name' });

    const { rows } = tableChildren(root);
    expect(rows).toHaveLength(1);
    expect(rows[0][0].props).toMatchObject({ text: 'Bob' });

    engine.dispose();
  });

  test('re-render: explicit columns + inline rows → derived columns', async () => {
    const engine = await createTestEngine();

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [{ title: 'Val', value: 'val' }],
          from: { '@expr/data_table': [{ val: 1 }] },
        },
      }),
    );

    let root = unwrapBoundary(engine.buildSnapshot().root!);
    expect(root.type).toBe('@element/table');
    let { header, rows } = tableChildren(root);
    expect(header).toHaveLength(1);
    expect(header[0].props).toMatchObject({ text: 'Val' });
    expect(rows).toHaveLength(1);

    engine.render(
      block({
        '@block/table': {
          // No `columns` → derived from the resolved table (X).
          from: { '@expr/data_table': [{ X: 10 }, { X: 20 }] },
        },
      }),
    );
    await engine.waitUntilSettled();

    root = unwrapBoundary(engine.buildSnapshot().root!);
    expect(root.type).toBe('@element/table');
    ({ header, rows } = tableChildren(root));
    expect(header).toHaveLength(1);
    expect(rows).toHaveLength(2);

    engine.dispose();
  });

  test('re-render: change columns while keeping rows', async () => {
    const engine = await createTestEngine();

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Age', value: 'age' },
          ],
          from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
        },
      }),
    );

    let root = unwrapBoundary(engine.buildSnapshot().root!);
    let { header, rows } = tableChildren(root);
    expect(header).toHaveLength(2);
    expect(rows[0]).toHaveLength(2);

    engine.render(
      block({
        '@block/table': {
          columns: [{ title: 'Name', value: 'name' }],
          from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
        },
      }),
    );
    await engine.waitUntilSettled();

    root = unwrapBoundary(engine.buildSnapshot().root!);
    ({ header, rows } = tableChildren(root));
    expect(header).toHaveLength(1);
    expect(header[0].props).toMatchObject({ text: 'Name', title: 'Name' });
    expect(rows[0]).toHaveLength(1);
    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });

    engine.dispose();
  });

  test('compact maps to comfortable / condensed density', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'X', value: 'x' }],
        from: { '@expr/data_table': [{ x: 1 }] },
      }),
    );
    // Default (compact omitted) → comfortable. Default overflow is pagination,
    // so the element reserves a full page's worth of rows (default page size).
    expect(snapshot.root!.props).toMatchObject({ density: 'comfortable', reservedRows: 10 });

    engine.render(
      block('@block/table', {
        columns: [{ title: 'X', value: 'x' }],
        from: { '@expr/data_table': [{ x: 1 }] },
        compact: true,
      }),
    );
    await engine.waitUntilSettled();
    expect(unwrapBoundary(engine.buildSnapshot().root!).props).toMatchObject({
      density: 'condensed',
    });

    engine.dispose();
  });

  test('detail is null before any row is clicked but onRowClick is wired up', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }],
        },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      }),
    );

    const root = snapshot.root!;
    expect(tableChildren(root).detail).toBeNull();

    const props = root.props! as unknown as {
      onRowClick: (idx: number) => void;
      rowAriaHasPopup: string;
    };
    expect(typeof props.onRowClick).toBe('function');
    expect(props.rowAriaHasPopup).toBe('dialog');

    engine.dispose();
  });

  test('row click renders the detail drawer with that row in body context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }],
        },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      }),
    );

    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    onRowClick(1);
    await engine.waitUntilSettled();

    const { detail } = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
    expect(detail).not.toBeNull();
    expect(detail!.type).toBe('@element/drawer');
    const detailProps = detail!.props as {
      open: boolean;
      children: { body: { type: string; props: { text: string } } };
    };
    expect(detailProps.open).toBe(true);
    expect(detailProps.children.body.type).toBe('@element/text');
    expect(detailProps.children.body.props.text).toBe('Bob');

    engine.dispose();
  });

  /**
   * Read the drawer body text after clicking row 1, for the `as` tests below.
   * Each publishes the clicked row under a context key the drawer reads back
   * via `@expr/get`, which reads the field off the published single-row `Table`
   * (the cell-at-row-0 branch in `@expr/get`'s path resolver).
   */
  async function drawerText(
    as: BlockTableInput['as'],
    getPath: string,
    rows: Array<{ name: string }> = [{ name: 'Alice' }, { name: 'Bob' }],
    clickIdx = 1,
  ): Promise<string> {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': rows },
        as,
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get': getPath } },
            },
          },
        },
      }),
    );
    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    onRowClick(clickIdx);
    await engine.waitUntilSettled();
    const { detail } = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
    const text = (detail!.props as { children: { body: { props: { text: string } } } }).children
      .body.props.text;
    engine.dispose();
    return text;
  }

  test('as record form publishes selected under a renamed context key', async () => {
    expect(await drawerText({ selected: 'row' }, 'row.name')).toBe('Bob');
  });

  test('as bare string publishes the primary output (selected) under that key', async () => {
    expect(await drawerText('chosen', 'chosen.name')).toBe('Bob');
  });

  test('as list form publishes selected (alongside visible) under its own name', async () => {
    expect(await drawerText(['visible', 'selected'], 'selected.name')).toBe('Bob');
  });

  test('as publishes the visible page as a Table readable via @expr/get', async () => {
    // Single-row source so the visible-page column read resolves to a scalar.
    expect(await drawerText({ visible: 'rows' }, 'rows.name', [{ name: 'Solo' }], 0)).toBe('Solo');
  });

  test('as publishes the full result set (all) as a readable Table', async () => {
    // Exercises the gated `all` output (the separate unbounded query under
    // pagination); single row so the column read resolves to a scalar.
    expect(await drawerText({ all: 'everything' }, 'everything.name', [{ name: 'Solo' }], 0)).toBe(
      'Solo',
    );
  });

  test('as selected output updates on re-click without closing', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
        as: { selected: 'row' },
        row_trigger: {
          click: {
            '@block/drawer': { title: 'Row', '@block/text': { text: { '@expr/get': 'row.name' } } },
          },
        },
      }),
    );
    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    const read = () => {
      const { detail } = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
      return (detail!.props as { children: { body: { props: { text: string } } } }).children.body
        .props.text;
    };

    onRowClick(0);
    await engine.waitUntilSettled();
    expect(read()).toBe('Alice');

    onRowClick(1);
    await engine.waitUntilSettled();
    expect(read()).toBe('Bob');

    engine.dispose();
  });

  test('a `click` drawer renders `@block/kv from: "selected"` — the clicked row as a record', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [
            { name: 'Alice', role: 'admin' },
            { name: 'Bob', role: 'guest' },
          ],
        },
        as: 'selected',
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/kv': {
                from: 'selected',
                chrome: false,
                columns: [
                  { value: 'name', title: 'Name' },
                  { value: 'role', title: 'Role' },
                ],
              },
            },
          },
        },
      }),
    );
    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    onRowClick(1);
    await engine.waitUntilSettled();

    // The drawer body is the kv element directly (chrome: false), fed the
    // `selected` single-row table by name — no re-query — so it renders the
    // clicked row: Bob / guest.
    const { detail } = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
    const body = unwrapBoundary(
      (detail!.props as { children: { body: SnapshotNode } }).children.body,
    );
    expect(body.type).toBe('@element/kv');
    const values = Object.values(
      (body.props as { children: { values: Record<string, SnapshotNode> } }).children.values,
    ).map((value) => (value.props as { text?: string }).text);
    expect(values).toEqual(['Bob', 'guest']);

    engine.dispose();
  });

  test('drawer setOpen(false) clears the selection so detail returns to null', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }],
        },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      }),
    );

    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    onRowClick(0);
    await engine.waitUntilSettled();

    const opened = tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail;
    expect(opened).not.toBeNull();
    const setOpen = (opened!.props as { setOpen: (v: boolean) => void }).setOpen;

    setOpen(false);
    await engine.waitUntilSettled();

    expect(tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail).toBeNull();

    engine.dispose();
  });

  test('clicking a different row swaps the detail context without closing in between', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }],
        },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      }),
    );

    const onRowClick = (snapshot.root!.props as unknown as { onRowClick: (i: number) => void })
      .onRowClick;
    onRowClick(0);
    await engine.waitUntilSettled();
    expect(
      (
        tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail!.props as {
          children: { body: { props: { text: string } } };
        }
      ).children.body.props.text,
    ).toBe('Alice');

    onRowClick(1);
    await engine.waitUntilSettled();
    expect(
      (
        tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail!.props as {
          children: { body: { props: { text: string } } };
        }
      ).children.body.props.text,
    ).toBe('Bob');

    engine.dispose();
  });

  test('onRowClick / rowAriaHasPopup / detail are omitted when no rowClick is supplied', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );

    const props = snapshot.root!.props! as unknown as {
      onRowClick?: (idx: number) => void;
      rowAriaHasPopup?: string;
    };
    expect(props.onRowClick).toBeUndefined();
    expect(props.rowAriaHasPopup).toBeUndefined();
    expect(tableChildren(snapshot.root!).detail).toBeNull();

    engine.dispose();
  });

  test('a `link` slot renders each row as a resolved @element/link with the row in scope', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
        row_trigger: {
          link: {
            route: {
              route: 'users/{Name}',
              params: { Name: { '@expr/get_context': 'name' } },
              label: { '@expr/get_context': 'name' },
            },
          },
        },
      }),
    );

    const root = snapshot.root!;
    const rowLinks = (root.props!.children as { rowLinks?: SnapshotNode[] | null }).rowLinks;

    // One fully-resolved anchor per row, each targeting its own row.
    expect(rowLinks).not.toBeNull();
    expect(rowLinks).toHaveLength(2);
    expect(rowLinks![0].type).toBe('@element/link');
    // Each row's placeholder resolved into a frame id.
    expect(rowLinks![0].props).toMatchObject({ to: { frame_id: 'users/Alice' } });
    expect(rowLinks![1].props).toMatchObject({ to: { frame_id: 'users/Bob' } });

    // The `link` arm carries none of the drawer affordances.
    const props = root.props! as unknown as { onRowClick?: unknown; rowAriaHasPopup?: unknown };
    expect(props.onRowClick).toBeUndefined();
    expect(props.rowAriaHasPopup).toBeUndefined();
    expect(tableChildren(root).detail).toBeNull();

    engine.dispose();
  });

  test("row links use each row's route and query", async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: {
          '@expr/data_table': [
            { name: 'Alice', route: 'users/Alice/+/detections', event: 'evt-1' },
            { name: 'Bob', route: 'users/Bob/+/detections', event: 'evt-2' },
          ],
        },
        row_trigger: {
          link: {
            frame_id: {
              frame_id: { '@expr/get_context': 'route' },
              query: { event: { '@expr/get_context': 'event' } },
            },
          },
        },
      }),
    );
    const rowLinks = (snapshot.root!.props!.children as { rowLinks?: SnapshotNode[] | null })
      .rowLinks;
    expect(rowLinks!.map((link) => link.props!.to)).toEqual([
      { frame_id: 'users/Alice/+/detections', query: { event: 'evt-1' } },
      { frame_id: 'users/Bob/+/detections', query: { event: 'evt-2' } },
    ]);
    engine.dispose();
  });

  test('row frame links fill an expression id from each row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Key', value: 'key' }],
        from: {
          '@expr/data_table': [
            { home: 'users/Alice', key: 'a / b' },
            { home: '', key: 'c' },
          ],
        },
        row_trigger: {
          link: {
            route: {
              route: { '@expr/handlebars': '{{#if home}}{{home}}/{{/if}}+/detections/{Key}' },
              params: { Key: { '@expr/get_context': 'key' } },
            },
          },
        },
      }),
    );
    const rowLinks = (snapshot.root!.props!.children as { rowLinks?: SnapshotNode[] | null })
      .rowLinks;
    expect(rowLinks!.map((link) => link.props!.to)).toEqual([
      { frame_id: 'users/Alice/+/detections/a%20%2F%20b' },
      { frame_id: '+/detections/c' },
    ]);
    engine.dispose();
  });

  test('`link` defaults its accessible label to the target when none is given', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
        row_trigger: { link: { to: 'https://example.com/docs' } },
      }),
    );

    const rowLinks = (snapshot.root!.props!.children as { rowLinks?: SnapshotNode[] | null })
      .rowLinks;
    expect(rowLinks).toHaveLength(1);
    expect(rowLinks![0].type).toBe('@element/link');
    // The anchor's child (its accessible name) falls back to the target.
    const label = rowLinks![0].props!.children as SnapshotNode;
    expect(label.props).toMatchObject({ text: 'https://example.com/docs' });

    engine.dispose();
  });

  test('a `peek` row trigger resolves a link per row and activates the triggerable', async () => {
    const engine = await createTestEngine();
    const table = block('@block/table', {
      columns: [{ title: 'Name', value: 'name' }],
      from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
      row_trigger: {
        peek: {
          link: { to: { '@expr/handlebars': 'https://example.com/{{name}}' } },
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      },
    });
    let snapshot = await renderUnwrappedAndSettle(engine, table);

    const props = snapshot.root!.props!;
    const { rowLinks } = props.children as { rowLinks: SnapshotNode[] | null };
    expect(rowLinks?.map((node) => node.props!.to)).toEqual([
      { url: 'https://example.com/Alice' },
      { url: 'https://example.com/Bob' },
    ]);
    expect(props.rowAriaHasPopup).toBe('dialog');

    (props.onRowClick as (rowIdx: number) => void)(1);
    snapshot = await renderUnwrappedAndSettle(engine, table);
    const { detail } = snapshot.root!.props!.children as { detail: SnapshotNode | null };
    expect(JSON.stringify(detail)).toContain('Bob');

    engine.dispose();
  });

  test('an expression chooses the row trigger arm once for the table', async () => {
    const table = (mode: string) => ({
      '@block/context': {
        extend: { mode },
        ...block('@block/table', {
          columns: [{ title: 'Name', value: 'name' }],
          from: { '@expr/data_table': [{ name: 'Alice' }] },
          row_trigger: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'mode' },
                cases: {
                  drawer: {
                    click: {
                      '@block/drawer': {
                        title: { '@expr/handlebars': 'Row {{name}}' },
                        '@block/text': 'x',
                      },
                    },
                  },
                },
                default: { link: { to: { '@expr/handlebars': 'https://example.com/{{name}}' } } },
              },
            },
          },
        }),
      },
    });
    const modes = async (mode: string) => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, table(mode));
      const props = findNodeByType(snapshot.root!, '@element/table')!.props!;
      const { rowLinks } = props.children as { rowLinks: SnapshotNode[] | null };
      engine.dispose();
      return {
        clickable: props.onRowClick !== undefined,
        links: rowLinks?.map((node) => node.props!.to) ?? null,
      };
    };

    expect(await modes('drawer')).toEqual({ clickable: true, links: null });
    expect(await modes('page')).toEqual({
      clickable: false,
      links: [{ url: 'https://example.com/Alice' }],
    });
  });

  test('drawer body preserves the clicked row even if data refresh swaps the row at that index', async () => {
    const engine = await createTestEngine();
    const rowClickDrawer = {
      '@block/drawer': {
        title: 'Row',
        '@block/text': { text: { '@expr/get_context': 'name' } },
      },
    } as const;

    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
        row_trigger: { click: rowClickDrawer },
      }),
    );

    const onRowClick = (
      unwrapBoundary(engine.buildSnapshot().root!).props as unknown as {
        onRowClick: (idx: number) => void;
      }
    ).onRowClick;
    onRowClick(1);
    await engine.waitUntilSettled();
    expect(
      (
        tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail!.props as {
          children: { body: { props: { text: string } } };
        }
      ).children.body.props.text,
    ).toBe('Bob');

    engine.render(
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Carol' }, { name: 'Dave' }] },
        row_trigger: { click: rowClickDrawer },
      }),
    );
    await engine.waitUntilSettled();

    const detail = tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail;
    expect(detail).not.toBeNull();
    expect(
      (detail!.props as { children: { body: { props: { text: string } } } }).children.body.props
        .text,
    ).toBe('Bob');

    engine.dispose();
  });

  test('removing rowClick from a re-render closes the open drawer', async () => {
    const engine = await createTestEngine();
    const rowClickDrawer = {
      '@block/drawer': {
        title: 'Row',
        '@block/text': { text: { '@expr/get_context': 'name' } },
      },
    } as const;

    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
        row_trigger: { click: rowClickDrawer },
      }),
    );
    const onRowClick = (
      unwrapBoundary(engine.buildSnapshot().root!).props as unknown as {
        onRowClick: (idx: number) => void;
      }
    ).onRowClick;
    onRowClick(0);
    await engine.waitUntilSettled();
    expect(tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail).not.toBeNull();

    engine.render(
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );
    await engine.waitUntilSettled();
    expect(tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail).toBeNull();

    engine.render(
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
        row_trigger: { click: rowClickDrawer },
      }),
    );
    await engine.waitUntilSettled();
    expect(tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail).toBeNull();

    engine.dispose();
  });

  test('exposes expandedRowIdx for the selected row and clears it on close', async () => {
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: 'Row',
              '@block/text': { text: { '@expr/get_context': 'name' } },
            },
          },
        },
      }),
    );

    const initialProps = unwrapBoundary(engine.buildSnapshot().root!).props as unknown as {
      expandedRowIdx?: number;
      onRowClick: (idx: number) => void;
    };
    expect(initialProps.expandedRowIdx).toBeUndefined();

    initialProps.onRowClick(1);
    await engine.waitUntilSettled();
    const openedProps = unwrapBoundary(engine.buildSnapshot().root!).props as unknown as {
      expandedRowIdx?: number;
    };
    expect(openedProps.expandedRowIdx).toBe(1);

    const setOpen = (
      tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).detail!.props as {
        setOpen: (v: boolean) => void;
      }
    ).setOpen;
    setOpen(false);
    await engine.waitUntilSettled();
    const closedProps = unwrapBoundary(engine.buildSnapshot().root!).props as unknown as {
      expandedRowIdx?: number;
    };
    expect(closedProps.expandedRowIdx).toBeUndefined();

    engine.dispose();
  });

  test('re-render: change rows while keeping columns', async () => {
    const engine = await createTestEngine();

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/table': {
          columns: [{ title: 'Name', value: 'name' }],
          from: { '@expr/data_table': [{ name: 'Alice' }] },
        },
      }),
    );

    let root = unwrapBoundary(engine.buildSnapshot().root!);
    let { rows } = tableChildren(root);
    expect(rows).toHaveLength(1);
    expect(rows[0][0].props).toMatchObject({ text: 'Alice' });

    engine.render(
      block({
        '@block/table': {
          columns: [{ title: 'Name', value: 'name' }],
          from: {
            '@expr/data_table': [{ name: 'Bob' }, { name: 'Charlie' }],
          },
        },
      }),
    );
    await engine.waitUntilSettled();

    root = unwrapBoundary(engine.buildSnapshot().root!);
    ({ rows } = tableChildren(root));
    expect(rows).toHaveLength(2);
    expect(rows[0][0].props).toMatchObject({ text: 'Bob' });
    expect(rows[1][0].props).toMatchObject({ text: 'Charlie' });

    engine.dispose();
  });

  test('default overflow is pagination: emits a pagination element below the body', async () => {
    // A bare table (no `overflow`) paginates. The planner executes the
    // page and the count over the inline data, so 2 rows at the default page
    // size of 10 are a single page with a total.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(2) },
      }),
    );

    const root = snapshot.root!;
    const { rows, pagination } = tableChildren(root);
    expect(rows).toHaveLength(2);
    expect(pagination).not.toBeNull();
    expect(pagination!.type).toBe('@element/pagination');
    expect(pagination!.props).toMatchObject({
      page: 0,
      pageSize: 10,
      rowCount: 2,
      hasNext: false,
      total: 2,
      compact: false,
    });
    expect(root.props!.scrollable).toBeUndefined();

    engine.dispose();
  });

  test('pagination: a literal page_size sizes the pages; the page stays navigable', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(6) },
        overflow: { pagination: { page_size: 2 } },
      }),
    );

    // The literal flows through the bindable resolution as a read-only value.
    expect(snapshot.root!.props).toMatchObject({ reservedRows: 2 });

    // `page` defaults to writable in-memory state, so navigation still works.
    const onPageChange = (snapshot.root!.props!.children as { pagination: SnapshotNode }).pagination
      .props!.onPageChange as (page: number) => void;
    onPageChange(2);
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(2);

    engine.dispose();
  });

  test('pagination: clamps an out-of-range page binding into bounds', async () => {
    // 4 inline rows / pageSize 2 → 2 pages (maxPage 1). An in-memory `from`
    // has a total, so a `page` seeded to 99 (deep link / restored history)
    // clamps to the last valid page; the planner executes the real
    // LIMIT/OFFSET, so the body is the last slice.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(4) },
        overflow: { pagination: { page_size: { '@expr/state': 2 }, page: { '@expr/state': 99 } } },
      }),
    );

    const { rows, pagination } = tableChildren(snapshot.root!);
    expect(pagination!.props).toMatchObject({ total: 4, page: 1, hasNext: false });
    // Last page = the second slice: r2, r3.
    expect(rows.map((row) => (row[0].props as { text: string }).text)).toEqual(['r2', 'r3']);

    engine.dispose();
  });

  test('pagination: a page size below 1 pages one row at a time', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(3) },
        overflow: { pagination: { page_size: 0, page: { '@expr/state': 99 } } },
      }),
    );

    const { rows, pagination } = tableChildren(snapshot.root!);
    expect({ rows: rows.length, pagination: pagination!.props }).toMatchObject({
      rows: 1,
      pagination: { page: 2, pageSize: 1, hasNext: false, total: 3 },
    });

    engine.dispose();
  });

  test('pagination: a sort change resets the page to 0', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(6) },
        overflow: { pagination: { page_size: { '@expr/state': 2 } } },
        sort: {},
      }),
    );

    // The reserved-rows hint tracks the resolved page size.
    expect(snapshot.root!.props).toMatchObject({ reservedRows: 2 });

    // Navigate to page 1 (6 rows / pageSize 2 = 3 pages).
    const onPageChange = (snapshot.root!.props!.children as { pagination: SnapshotNode }).pagination
      .props!.onPageChange as (page: number) => void;
    onPageChange(1);
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(1);

    // Sorting starts a new session → page snaps back to 0.
    (unwrapBoundary(engine.buildSnapshot().root!).props as { sort: ElementTableSort }).sort.onSort!(
      'name',
    );
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(0);

    engine.dispose();
  });

  test('pagination: a from (resolved-query) change resets the page to 0', async () => {
    // The tagged `{ query }` form composes as a sub-query, so the wrap's SQL
    // carries the inner query text — changing the table changes the resolved
    // key, which is what resets the page. (A plain `@expr/query` would instead
    // evaluate to an external table under a stable `__inline_*` id, so the wrap
    // SQL wouldn't change and the page would be clamped, not reset.)
    //
    // Named-table queries aren't in the planner's external-table subset, so
    // they fall through to this stub. The `__total` column makes the count
    // wrap report 5 pages (so page 1 is reachable); only the page *index*
    // is asserted, so the slice body is irrelevant.
    const db = createMockFrameRuntime({
      engine: { query: async () => Table.fromArrays({ name: ['a', 'b'], __total: [10, 10] }) },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const makeBlock = (table: string) =>
      block({
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } },
          },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: { query: `SELECT name FROM ${table}` },
            overflow: { pagination: { page_size: { '@expr/state': 2 } } },
          },
        },
      });

    await renderUnwrappedAndSettle(engine, makeBlock('a'));

    const onPageChange = (
      unwrapBoundary(engine.buildSnapshot().root!).props!.children as { pagination: SnapshotNode }
    ).pagination.props!.onPageChange as (page: number) => void;
    onPageChange(1);
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(1);

    // A different `from` resolves to a different SQL → new session → page 0.
    engine.render(makeBlock('b'));
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(0);

    engine.dispose();
  });

  test('pagination: an expression `from` is evaluated once, not once per wrap', async () => {
    // An `@expr/query` `from` materialises to an external table, and each query
    // built over it lifts its own copy of that binding — so the identity, count
    // and slice wraps each used to evaluate the base query again. An external
    // table inside the base query (a context-held `Table` joined in) makes every
    // one of those a cache bypass, so the duplication is paid in full.
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          sqls.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: ['a', 'b'], __total: [10, 10] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: { '@expr/query': { from: 'events' } },
            overflow: { pagination: { page_size: 2 } },
          },
        },
      }),
    );

    // One evaluation of the base query; the count and slice wraps read the
    // materialised result, inside the planner's in-memory subset, so they
    // never reach the engine.
    expect(sqls).toEqual(['SELECT * FROM events']);

    // Paging re-resolves the slice through the existing subscription: the
    // external table replays, so the base query is not evaluated again, and
    // the new slice is served in memory.
    sqls.length = 0;
    const onPageChange = (
      unwrapBoundary(engine.buildSnapshot().root!).props!.children as { pagination: SnapshotNode }
    ).pagination.props!.onPageChange as (page: number) => void;
    onPageChange(1);
    await engine.waitUntilSettled();

    expect(sqls).toEqual([]);

    engine.dispose();
  });

  test('pagination: a re-query re-evaluates an expression `from` once', async () => {
    const sqls: string[] = [];
    const timerange$ = new BehaviorSubject<unknown>({ start: 0, end: 1000 });
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          sqls.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: ['a', 'b'], __total: [10, 10] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);

    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/raw': timerange$ } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: { '@expr/query': { from: 'events' } },
            overflow: { pagination: { page_size: 2 } },
          },
        },
      }),
    );

    sqls.length = 0;
    timerange$.next({ start: 500, end: 2000 });
    await engine.waitUntilSettled();

    // The base query — the expensive one, and the one a joined-in external
    // table makes uncacheable — runs once for the whole re-query. The count
    // and slice wraps over its rows are served in memory and never reach the
    // engine.
    expect(sqls).toEqual(['SELECT * FROM events']);

    engine.dispose();
  });

  test('a table-local filter over an expression `from` runs in memory', async () => {
    // The rows are a client-held Table and the predicate is a `WHERE` on both
    // wraps; the in-memory planner evaluates the comparison against the
    // external table, so neither wrap reaches the database. The planner
    // answers before the engine, so what the engine records is what went to
    // the database.
    const remote: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          remote.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ 'Pod Name': ['a', 'a', 'a', 'b'] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            // A space in the name: only `id("…")` can reference it in CEL.
            columns: [{ title: 'Pod', value: 'Pod Name', column: 'Pod Name' }],
            from: { '@expr/query': { from: 'pods' } },
            overflow: { pagination: { page_size: 2 } },
          },
        },
      }),
    );
    const readRows = () =>
      tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).rows.map(
        (row) => (row[0].props as { text: string }).text,
      );
    expect(readRows()).toEqual(['a', 'a']);

    // Page 1 of 2, so the reset below is observable.
    const onPageChange = (
      unwrapBoundary(engine.buildSnapshot().root!).props!.children as { pagination: SnapshotNode }
    ).pagination.props!.onPageChange as (page: number) => void;
    onPageChange(1);
    await engine.waitUntilSettled();
    expect(paginationPage(engine.buildSnapshot())).toBe(1);

    const root = unwrapBoundary(engine.buildSnapshot().root!);
    const applyCellFilter = (root.props as { onApplyCellFilter: (action: unknown) => void })
      .onApplyCellFilter;
    const cellFilters = (root.props as { cellFilters: { filter: unknown }[][] }).cellFilters;
    remote.length = 0;
    applyCellFilter(cellFilters[1][0].filter); // Pod Name = 'b' (the row on page 1)
    await engine.waitUntilSettled();

    // Filtered, recounted, and nothing reached the database: the planner
    // answers both `WHERE`-carrying wraps in process.
    expect(readRows()).toEqual(['b']);
    expect(remote).toEqual([]);
    // A new predicate is a new result set, so the page resets rather than
    // clamping — the same as the SQL path, where the `WHERE` changes the key.
    expect(paginationPage(engine.buildSnapshot())).toBe(0);

    engine.dispose();
  });

  test('a table-local filter on a computed column runs in memory over its alias', async () => {
    const remote: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          remote.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: [] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Band', value: "if(age > 26, 'senior', 'junior')", id: 'band' },
        ],
        from: {
          '@expr/data_table': [
            { name: 'Alice', age: 30 },
            { name: 'Bob', age: 25 },
            { name: 'Cleo', age: 41 },
          ],
        },
      }),
    );
    const readRows = () =>
      tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).rows.map(
        (row) => (row[0].props as { text: string }).text,
      );
    expect(readRows()).toEqual(['Alice', 'Bob', 'Cleo']);

    const root = unwrapBoundary(engine.buildSnapshot().root!);
    const applyCellFilter = (root.props as { onApplyCellFilter: (action: unknown) => void })
      .onApplyCellFilter;
    const cellFilters = (root.props as { cellFilters: { filter: unknown }[][] }).cellFilters;
    applyCellFilter(cellFilters[0][1].filter); // band = 'senior'
    await engine.waitUntilSettled();

    // The predicate names the projected alias, which the sub-query wrapping
    // the client-held rows produces, so the planner answers in process.
    expect(readRows()).toEqual(['Alice', 'Cleo']);
    expect(remote).toEqual([]);

    engine.dispose();
  });

  test('a table-local filter over a composed `from` stays a SQL WHERE', async () => {
    // Nothing is materialised here — the tagged `{ query }` composes as a
    // sub-query — so the predicate belongs in the SQL, where the database can
    // prune on it.
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          sqls.push(toFragmentObject(query).sql.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: ['a', 'b'], __total: [2, 2] });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name', column: 'name' }],
            from: { query: 'SELECT name FROM events' },
            overflow: { pagination: { page_size: 2 } },
          },
        },
      }),
    );
    const root = unwrapBoundary(engine.buildSnapshot().root!);
    const applyCellFilter = (root.props as { onApplyCellFilter: (action: unknown) => void })
      .onApplyCellFilter;
    const cellFilters = (root.props as { cellFilters: { filter: unknown }[][] }).cellFilters;
    sqls.length = 0;
    applyCellFilter(cellFilters[1][0].filter); // name = 'b'
    await engine.waitUntilSettled();

    expect(sqls.length).toBeGreaterThan(0);
    for (const sql of sqls) {
      expect(sql).toMatch(/WHERE name = \{qp0:String\}/);
    }

    engine.dispose();
  });

  test('a row `background_color` over a composed `from` keeps the page in SQL', async () => {
    // The row tint is a select item of the wrap around `from`, so a tagged
    // `from` stays a sub-query and `LIMIT`/`OFFSET` push down.
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          sqls.push(bindMockStatement(query).readable.replace(/\s+/g, ' '));
          return Table.fromArrays({
            name: ['a', 'b'],
            __total: [2, 2],
            __row_bg: ['error', 'success'],
          });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: { query: 'SELECT name, level FROM events' },
            background_color: "multiIf(level = 'high', 'error', 'success')",
            overflow: { pagination: { page_size: 2 } },
          },
        },
      }),
    );

    // A database `from` pages without a count: each statement fetches the
    // page plus one row.
    expect(sqls).not.toHaveLength(0);
    for (const sql of sqls) {
      expect(sql).not.toMatch(/count\(\)/);
      expect(sql).toMatch(/LIMIT 0, 3$/);
    }
    // The tint is computed by the database, inside the composed statement, and
    // nothing is lifted into an external table.
    for (const sql of sqls) {
      expect(sql).toMatch(/AS __row_bg/);
      expect(sql).not.toMatch(/__inline_/);
    }
    // …and the rows it returns still carry the tint.
    expect(
      (unwrapBoundary(snapshot.root!).props as { cellBackgrounds: unknown }).cellBackgrounds,
    ).toEqual([['error'], ['success']]);

    engine.dispose();
  });

  test('a bare view-table `from` pages in SQL, under the ambient window and filters', async () => {
    // The reference composes as a sub-query whose view CTE keeps the window and
    // filters, so `LIMIT`/`OFFSET` reach the database.
    const sqls: string[] = [];
    const view = buildView({
      tables: {
        events: tableBinding({
          timestamp: 'Timestamp',
          scalars: { Timestamp: 'Timestamp', name: 'name', level: 'level' },
        }),
      },
    });
    const db = createMockFrameRuntime({
      view,
      engine: {
        compile: COMPILE_AGAINST_VIEW,
        query: async (query) => {
          sqls.push(bindMockStatement(query).readable.replace(/\s+/g, ' '));
          return Table.fromArrays({ name: ['a', 'b'], __total: [2, 2] });
        },
      },
    });
    const filters = createFilterAPI({});
    filters.add({ expression: { sql: "level = 'high'", parameters: {} }, label: "level = 'high'" });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: {
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
            [FILTER_CONTEXT_KEY]: { '@expr/literal': filters },
          },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: 'events',
            overflow: { pagination: { page_size: 10 } },
          },
        },
      }),
    );

    expect(sqls).not.toHaveLength(0);
    for (const sql of sqls) {
      expect(sql).not.toMatch(/count\(\)/);
      expect(sql).toMatch(/LIMIT 0, 11$/);
    }
    for (const sql of sqls) {
      // The view CTE the wraps read, with the bound filter and window in it.
      expect(sql).toMatch(
        /WITH events AS \(SELECT .+ WHERE level = 'high' AND \(Timestamp >= fromUnixTimestamp64Milli\(1000\) AND Timestamp < fromUnixTimestamp64Milli\(2000\)\)\)/,
      );
      expect(sql).not.toMatch(/__inline_/);
    }
    expect(tableChildren(unwrapBoundary(snapshot.root!)).rows).toHaveLength(2);

    engine.dispose();
  });

  test('a database `from` pages with prev/next and steps back to page 0 past the end', async () => {
    // 25 rows at 10 per page. Page 5 is empty, so the table steps back to page
    // 0, whose page-plus-one fetch returns 11 rows: 10 displayed, and a next
    // page exists. No statement counts the rows.
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          const sql = bindMockStatement(query).readable.replace(/\s+/g, ' ');
          sqls.push(sql);
          const [, offset, size] = /LIMIT (\d+), (\d+)$/.exec(sql)!.map(Number);
          const names = Array.from({ length: 25 }, (_, i) => `r${i}`).slice(
            offset,
            offset! + size!,
          );
          return Table.fromArrays({ name: names });
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from: { query: 'SELECT name FROM events' },
            overflow: { pagination: { page_size: 10, page: { '@expr/state': 5 } } },
          },
        },
      }),
    );

    const { rows, pagination } = tableChildren(unwrapBoundary(snapshot.root!));
    expect({
      limits: sqls.map((sql) => /LIMIT \d+, \d+$/.exec(sql)![0]),
      rows: rows.length,
      pagination: pagination!.props,
    }).toMatchObject({
      limits: ['LIMIT 50, 11', 'LIMIT 0, 11'],
      rows: 10,
      pagination: { page: 0, rowCount: 10, hasNext: true, total: null },
    });

    engine.dispose();
  });

  test('`from` changing shape on a live node keeps rendering', async () => {
    // Only an expression `from` is compiled to a materialised `Table`, so the
    // two shapes take different branches. The compile must stay outside the
    // branch: the memo holding it tracks a fixed hook count, and re-rendering
    // the same node with the other shape would otherwise blow it up.
    const shapes: Array<[string, BlockTableInput['from']]> = [
      ['expression', { '@expr/query': { from: 'events' } }],
      ['tagged query', { query: 'SELECT name FROM events' }],
      ['bare reference', 'some_cte'],
    ];
    const makeBlock = (from: BlockTableInput['from']) =>
      block({
        '@block/context': {
          extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
          '@block/table': {
            columns: [{ title: 'Name', value: 'name' }],
            from,
            overflow: { pagination: { page_size: 2 } },
          },
        },
      });

    for (const [fromLabel, fromValue] of shapes) {
      for (const [toLabel, toValue] of shapes) {
        if (fromLabel === toLabel) {
          continue;
        }
        const errors: unknown[] = [];
        const db = createMockFrameRuntime({
          engine: { query: async () => Table.fromArrays({ name: ['a', 'b'], __total: [2, 2] }) },
        });
        const engine = await createTestEngine(undefined, undefined, (e) => errors.push(e), db);

        await renderUnwrappedAndSettle(engine, makeBlock(fromValue));
        engine.render(makeBlock(toValue));
        await engine.waitUntilSettled();

        const root = unwrapBoundary(engine.buildSnapshot().root!);
        const rows = (root.props!.children as { rows: SnapshotNode[][] }).rows;
        expect(
          { case: `${fromLabel} -> ${toLabel}`, errors, rows: rows.length },
          `${fromLabel} -> ${toLabel}`,
        ).toEqual({ case: `${fromLabel} -> ${toLabel}`, errors: [], rows: 2 });

        engine.dispose();
      }
    }
  });

  test('scroll: emits scrollable + listener slots, no pagination element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }, { name: 'Bob' }] },
        overflow: { scroll: {} },
      }),
    );

    const root = snapshot.root!;
    const { rows, pagination } = tableChildren(root);
    expect(rows).toHaveLength(2);
    expect(pagination).toBeNull();
    expect(root.props!.scrollable).toBe(true);
    expect(root.props!.boundedHeight).toBe(true);
    expect(typeof root.props!.onScrollTop).toBe('function');
    expect(typeof root.props!.onScrollBottom).toBe('function');
    // Scroll mode has no fixed page, so it reserves nothing.
    expect(root.props!.reservedRows).toBeUndefined();

    engine.dispose();
  });

  test('scroll with content_height: auto omits boundedHeight so every row renders', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(6) },
        overflow: { scroll: {} },
        content_height: 'auto',
      }),
    );

    const root = snapshot.root!;
    expect(tableChildren(root).rows).toHaveLength(6);
    expect(root.props!.scrollable).toBe(true);
    expect(root.props!.boundedHeight).toBeUndefined();

    engine.dispose();
  });

  test('content_height: auto omits reservedRows so the body sizes to content', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': inlineRows(6) },
        overflow: { pagination: { page_size: { '@expr/state': 2 } } },
        content_height: 'auto',
      }),
    );

    // `auto` height: paginates, but reserves no full-page footprint.
    const { pagination } = tableChildren(snapshot.root!);
    expect(pagination).not.toBeNull();
    expect(snapshot.root!.props!.reservedRows).toBeUndefined();

    engine.dispose();
  });

  test('sort: omitted leaves headers inert (no sort affordance)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
      }),
    );

    expect(tableSort(snapshot.root!)).toBeUndefined();

    engine.dispose();
  });

  test('sort: enabled=false suppresses the sort affordance', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [{ title: 'Name', value: 'name' }],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
        sort: { enabled: false },
      }),
    );

    expect(tableSort(snapshot.root!)).toBeUndefined();

    engine.dispose();
  });

  test('sort: exposes per-header sortable columns; template/block headers are null', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Greeting', template: 'Hi {{name}}' },
          { title: 'Actions', block: { '@block/text': { text: { '@expr/get_context': 'name' } } } },
        ],
        from: { '@expr/data_table': [{ name: 'Alice' }] },
        sort: {},
      }),
    );

    const sort = tableSort(snapshot.root!);
    expect(sort).toBeDefined();
    expect(sort!.columns).toEqual(['name', null, null]);
    // Nothing sorted yet → no active column/direction.
    expect(sort!.column).toBeUndefined();
    expect(sort!.direction).toBeUndefined();

    engine.dispose();
  });

  test('sort: a block column with `column` gets a sortable header', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          {
            title: 'Share',
            column: 'share',
            block: { '@block/progress': { value: { '@expr/get_context': 'share' } } },
          },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', share: 0.4 }] },
        sort: {},
      }),
    );

    const sort = tableSort(snapshot.root!);
    expect(sort!.columns).toEqual(['name', 'share']);

    engine.dispose();
  });

  test('sort: `column` is the sort key only when it is an output column', async () => {
    // `age` names another output column → the header sorts by it; `missing`
    // names a column outside the output (the aggregate-alias redirect) → a
    // value column falls back to its displayed value, and a block column's
    // header stays inert rather than feeding an unresolvable ORDER BY.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name', column: 'age' },
          { title: 'Alias', value: 'age', column: 'missing' },
          {
            title: 'Dangling',
            column: 'missing',
            block: { '@block/text': { text: { '@expr/get_context': 'name' } } },
          },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
        sort: {},
      }),
    );

    const sort = tableSort(snapshot.root!);
    expect(sort!.columns).toEqual(['age', 'age', null]);

    engine.dispose();
  });

  test('sort: onSort sorts a fresh column ASC, then flips, then switches column', async () => {
    // The assertions are on the sort *state*; the data-layer sort itself
    // is exercised by the planner here and asserted in the integration
    // suite.
    const engine = await createTestEngine();
    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        columns: [
          { title: 'Name', value: 'name' },
          { title: 'Age', value: 'age' },
        ],
        from: { '@expr/data_table': [{ name: 'Alice', age: 30 }] },
        sort: {},
      }),
    );

    const sortOf = () => tableSort(unwrapBoundary(engine.buildSnapshot().root!))!;

    // First click on an unsorted column → ASC.
    sortOf().onSort!('name');
    await engine.waitUntilSettled();
    expect(sortOf()).toMatchObject({ column: 'name', direction: 'ASC' });

    // Re-click the active column → flip to DESC.
    sortOf().onSort!('name');
    await engine.waitUntilSettled();
    expect(sortOf()).toMatchObject({ column: 'name', direction: 'DESC' });

    // Click a different column → that column, ASC.
    sortOf().onSort!('age');
    await engine.waitUntilSettled();
    expect(sortOf()).toMatchObject({ column: 'age', direction: 'ASC' });

    engine.dispose();
  });

  // Regression: a `from` that resolves ASYNCHRONOUSLY to a non-table must be
  // reported exactly once — through the node's error boundary — with no
  // accompanying unhandled rxjs error. The table fans `from` out into several
  // pipelines (slice, count, resolved key) whose state-relay effects
  // (`session$`, `effectivePage$`) subscribe the same erroring stream; without
  // an error handler those relays would re-report the (already-handled) failure
  // via rxjs `reportUnhandledError`, double-reporting it (and crashing the
  // headless validation process). The synchronous resolution path does not trip
  // this — the error settles during initial subscription — so the source must
  // emit on a later tick. See `subscribeRelay`.
  test('an async-erroring `from` is reported once, with no unhandled rxjs error', async () => {
    const unhandled: unknown[] = [];
    const previousOnUnhandledError = config.onUnhandledError;
    config.onUnhandledError = (error) => unhandled.push(error);

    const errors: unknown[] = [];
    try {
      const engine = await createTestEngine(undefined, undefined, (error) => errors.push(error));

      await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          // `@expr/raw` passes the Observable through as the inline `from`; it
          // emits a number on a later tick, so resolution rejects.
          from: { '@expr/raw': timer(0).pipe(map(() => 42)) },
          columns: [{ title: 'N', value: 'n' }],
        }),
      );
      // Let any rxjs `reportUnhandledError` (scheduled on a macrotask) fire.
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(errors.length).toBeGreaterThan(0);
      expect(unhandled).toEqual([]);

      engine.dispose();
    } finally {
      config.onUnhandledError = previousOnUnhandledError;
    }
  });

  describe('displayed_columns', () => {
    const headerTexts = (root: SnapshotNode) =>
      tableChildren(root).header.map((cell) => (cell.props as { text: string }).text);
    const columnsProp = (root: SnapshotNode) =>
      (root.props as { columns?: ElementTableColumns }).columns;
    const people = {
      '@expr/data_table': [
        { name: 'Alice', age: 30, city: 'Oslo' },
        { name: 'Bob', age: 25, city: 'Lima' },
      ],
    };

    test('a literal list picks and orders the columns and hands the element no controls', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Age', value: 'age' },
            { title: 'City', value: 'city' },
          ],
          displayed_columns: ['city', 'name'],
          from: people,
        }),
      );

      const root = snapshot.root!;
      expect(headerTexts(root)).toEqual(['City', 'Name']);
      expect(
        tableChildren(root).rows.map((row) =>
          row.map((cell) => (cell.props as { text: string }).text),
        ),
      ).toEqual([
        ['Oslo', 'Alice'],
        ['Lima', 'Bob'],
      ]);
      expect(columnsProp(root)).toBeUndefined();

      engine.dispose();
    });

    test('keys naming no column are ignored, and a list leaving nothing falls back to every column', async () => {
      const engine = await createTestEngine();
      const columns = [
        { title: 'Name', value: 'name' },
        { title: 'Age', value: 'age' },
      ];
      const partial = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', { columns, displayed_columns: ['gone', 'age'], from: people }),
      );
      expect(headerTexts(partial.root!)).toEqual(['Age']);

      const none = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', { columns, displayed_columns: ['gone'], from: people }),
      );
      expect(headerTexts(none.root!)).toEqual(['Name', 'Age']);

      engine.dispose();
    });

    test('omitted, every column shows and the element controls hide, reorder and reset', async () => {
      const engine = await createTestEngine();
      await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Age', value: 'age' },
            { title: 'City', value: 'city' },
          ],
          from: people,
          sort: {},
        }),
      );
      const root = () => unwrapBoundary(engine.buildSnapshot().root!);
      const controls = columnsProp(root())!;
      const available = [
        { id: 'name', title: 'Name' },
        { id: 'age', title: 'Age' },
        { id: 'city', title: 'City' },
      ];
      expect(controls.displayed).toEqual(available);
      expect(controls.available).toEqual(available);

      controls.onChange(['city', 'name']);
      await engine.waitUntilSettled();
      expect(headerTexts(root())).toEqual(['City', 'Name']);
      expect(columnsProp(root())!.displayed).toEqual([available[2], available[0]]);
      // Per-header slots follow the displayed columns.
      expect(tableSort(root())!.columns).toEqual(['city', 'name']);

      columnsProp(root())!.onChange(undefined);
      await engine.waitUntilSettled();
      expect(headerTexts(root())).toEqual(['Name', 'Age', 'City']);

      engine.dispose();
    });

    test('a writable binding takes the change, so a state expression persists it', async () => {
      const engine = await createTestEngine();
      await renderUnwrappedAndSettle(
        engine,
        block({
          '@block/context': {
            extend: { shown: { '@expr/state': { defaults: ['age'] } } },
            '@block/table': {
              columns: [
                { title: 'Name', value: 'name' },
                { title: 'Age', value: 'age' },
              ],
              displayed_columns: { '@expr/context_state': 'shown' },
              from: people,
            },
          },
        }),
      );
      const root = () => unwrapBoundary(engine.buildSnapshot().root!);
      expect(headerTexts(root())).toEqual(['Age']);

      columnsProp(root())!.onChange(['name', 'age']);
      await engine.waitUntilSettled();
      expect(headerTexts(root())).toEqual(['Name', 'Age']);

      engine.dispose();
    });

    test('column keys: `id`, then the displayed output column, then `column`, then a literal title, then the position', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Next', value: 'age + 1', id: 'next' },
            { title: 'Doubled', value: 'age * 2' },
            { title: 'Name', value: 'name' },
            { title: 'Badge', column: 'city', '@block/badge': 'x' },
            { title: 'Greeting', template: 'Hi {{name}}' },
            // A resolved title is not a key: it may follow a control.
            { title: { '@expr/literal': 'Dynamic' }, template: 'Hi {{name}}' },
            { title: 'Name again', value: 'name' },
          ],
          from: people,
        }),
      );
      expect(columnsProp(snapshot.root!)!.available.map((column) => column.id)).toEqual([
        'next',
        'age * 2',
        'name',
        'city',
        'Greeting',
        '5',
        'name#2',
      ]);

      engine.dispose();
    });

    test('the selector goes to the panel header when the panel has one, else into the table', async () => {
      const engine = await createTestEngine();
      const columns = [
        { title: 'Name', value: 'name' },
        { title: 'Age', value: 'age' },
      ];
      const selectorOf = (node: SnapshotNode) =>
        ((node.props!.children as { columns?: SnapshotNode }).columns ?? null)?.type ?? null;

      const bare = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', { columns, from: people }),
      );
      expect(selectorOf(bare.root!)).toBe('@element/column_selector');

      await renderUnwrappedAndSettle(
        engine,
        block('@block/table', { title: 'People', columns, from: people }),
      );
      const inspectable = engine.buildSnapshot().root!;
      const panel = inspectable.props!.children as SnapshotNode;
      expect(panel.type).toBe('@element/panel');
      const panelChildren = panel.props!.children as { actions?: SnapshotNode; body: SnapshotNode };
      expect(panelChildren.actions?.type).toBe('@element/column_selector');
      expect(selectorOf(panelChildren.body)).toBeNull();

      engine.dispose();
    });
  });

  describe('defer', () => {
    test('deferred columns render pending, then fill in when the entry lands', async () => {
      // The defer entry is driven by a test-owned Subject: before it emits,
      // the table must render its `from` rows with skeleton placeholders in
      // the deferred column (not suspend); after it emits, the join fills the
      // cells. A raw observable holds no zone task, so settle doesn't wait on
      // it — which is exactly what lets the pending state be asserted
      // deterministically.
      const defer$ = new Subject<Array<{ id: string; cost: number }>>();
      const engine = await createTestEngine();
      engine.render(
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Cost', value: 'cost' },
          ],
          from: {
            '@expr/data_table': [
              { id: 'a', name: 'Alice' },
              { id: 'b', name: 'Bob' },
            ],
          },
          defer: {
            usage: { from: { '@expr/raw': defer$ }, on: 'id' },
          },
        }),
      );
      await engine.waitUntilSettled();

      const pendingSnapshot = engine.buildSnapshot();
      const pendingRows = tableChildren(unwrapBoundary(pendingSnapshot.root!)).rows;
      expect(pendingRows.map((cells) => cells.map((cell) => cell.type))).toEqual([
        ['@element/text', '@element/skeleton'],
        ['@element/text', '@element/skeleton'],
      ]);

      defer$.next([
        { id: 'b', cost: 25 },
        { id: 'a', cost: 30 },
      ]);
      await engine.waitUntilSettled();

      const settled = engine.buildSnapshot();
      const rows = tableChildren(unwrapBoundary(settled.root!)).rows;
      expect(
        rows.map((cells) => cells.map((cell) => (cell.props as { text: string }).text)),
      ).toEqual([
        ['Alice', '30'],
        ['Bob', '25'],
      ]);

      engine.dispose();
    });

    test('a page change or a changed entry shows placeholders until the entry lands, an equal entry keeps its values', async () => {
      // `@expr/page_costs` reads `visible` and, for each page it reads, waits
      // for the next `costs$` emission, as a query bounded by the page does.
      const costs$ = new Subject<Array<{ name: string; cost: number }>>();
      class PageCosts extends ExpressionInstance<unknown, unknown> {
        readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

        next(): void {
          this.output$.next(
            this.env.context.get('visible').pipe(
              switchAll(),
              switchMap(() => costs$),
            ),
          );
        }

        dispose(): void {
          this.output$.complete();
        }
      }
      const engine = await createTestEngine(undefined, { '@expr/page_costs': PageCosts });
      const from = { '@expr/data_table': inlineRows(2) };
      const table = (version: number) =>
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Cost', value: 'cost' },
          ],
          from,
          overflow: { pagination: { page_size: 1 } },
          defer: {
            costs: { from: { '@expr/page_costs': { version } } as never, on: 'name' },
          },
        });
      const cells = () =>
        tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).rows.map((row) =>
          row.map((cell) =>
            cell.type === '@element/skeleton' ? 'skeleton' : (cell.props as { text: string }).text,
          ),
        );

      const pending = (await renderUnwrappedAndSettle(engine, table(1)), cells());
      costs$.next([{ name: 'r0', cost: 1 }]);
      await engine.waitUntilSettled();
      const landed = cells();

      const pagination = (
        unwrapBoundary(engine.buildSnapshot().root!).props!.children as {
          pagination: SnapshotNode;
        }
      ).pagination;
      (pagination.props!.onPageChange as (page: number) => void)(1);
      await engine.waitUntilSettled();
      const nextPage = cells();
      costs$.next([{ name: 'r1', cost: 2 }]);
      await engine.waitUntilSettled();
      const nextPageLanded = cells();

      // A file read again gives an equal definition as new objects.
      engine.render(table(1));
      await engine.waitUntilSettled();
      const equalEntry = cells();

      engine.render(table(2));
      await engine.waitUntilSettled();
      const changedEntry = cells();
      costs$.next([{ name: 'r1', cost: 3 }]);
      await engine.waitUntilSettled();

      expect({
        pending,
        landed,
        nextPage,
        nextPageLanded,
        equalEntry,
        changedEntry,
        changedEntryLanded: cells(),
      }).toEqual({
        pending: [['r0', 'skeleton']],
        landed: [['r0', '1']],
        nextPage: [['r1', 'skeleton']],
        nextPageLanded: [['r1', '2']],
        equalEntry: [['r1', '2']],
        changedEntry: [['r1', 'skeleton']],
        changedEntryLanded: [['r1', '3']],
      });
      engine.dispose();
    });

    test('a deferred column is headed and formatted before its entry lands', async () => {
      // The column is not in the result until the join, so nothing has stamped
      // it — the view answers instead. Were it not to, the header would render
      // bare and re-lay out mid-load, and the first cells would show raw numbers.
      const defer$ = new Subject<Array<{ id: string; Cost: number }>>();
      const view: ParameterizedViewNode = parameterizedViewOf({
        spans: {
          table: 'spans',
          scalars: new Map([
            ['Cost', { title: 'Spend', expression: 'Cost', format: { currency: 'USD' } }],
          ]),
        },
      });
      const db = createMockFrameRuntime({ view });
      const engine = await createTestEngine(undefined, undefined, undefined, db);
      engine.render(
        block('@block/table', {
          columns: ['name', 'Cost'],
          from: {
            '@expr/data_table': [
              { id: 'a', name: 'Alice' },
              { id: 'b', name: 'Bob' },
            ],
          },
          defer: { usage: { from: { '@expr/raw': defer$ }, on: 'id' } },
        }),
      );
      await engine.waitUntilSettled();

      const pending = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
      expect(pending.header.map((cell) => (cell.props as { text: string }).text)).toEqual([
        'name',
        'Spend',
      ]);

      defer$.next([
        { id: 'a', Cost: 30 },
        { id: 'b', Cost: 25 },
      ]);
      await engine.waitUntilSettled();

      const settled = tableChildren(unwrapBoundary(engine.buildSnapshot().root!));
      expect(settled.header.map((cell) => (cell.props as { text: string }).text)).toEqual([
        'name',
        'Spend',
      ]);
      expect(settled.rows.map((cells) => (cells[1].props as { text: string }).text)).toEqual([
        '$30.00',
        '$25.00',
      ]);

      engine.dispose();
    });

    test('a record `on` joins across differently-named key columns', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Cost', value: 'cost' },
          ],
          from: { '@expr/data_table': [{ sid: 'a', name: 'Alice' }] },
          defer: {
            usage: {
              from: { '@expr/data_table': [{ session_id: 'a', cost: 42 }] },
              on: { sid: 'session_id' },
            },
          },
        }),
      );

      const { rows } = tableChildren(snapshot.root!);
      expect(rows[0].map((cell) => (cell.props as { text: string }).text)).toEqual(['Alice', '42']);

      engine.dispose();
    });

    test('rows without a defer match keep their skeleton columns, defer cells render empty', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Cost', value: 'cost' },
          ],
          from: {
            '@expr/data_table': [
              { id: 'a', name: 'Alice' },
              { id: 'c', name: 'Cara' },
            ],
          },
          defer: {
            usage: { from: { '@expr/data_table': [{ id: 'a', cost: 30 }] }, on: 'id' },
          },
        }),
      );

      const { rows } = tableChildren(snapshot.root!);
      expect(
        rows.map((cells) => cells.map((cell) => (cell.props as { text: string }).text)),
      ).toEqual([
        ['Alice', '30'],
        ['Cara', ''],
      ]);

      engine.dispose();
    });

    test('deferred columns are not sortable and take no table-local cell filter', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            { title: 'Model', value: 'model' },
          ],
          sort: {},
          from: { '@expr/data_table': [{ id: 'a', name: 'Alice' }] },
          defer: {
            usage: {
              from: { '@expr/data_table': [{ id: 'a', model: 'opus' }] },
              on: 'id',
            },
          },
        }),
      );

      // `name` comes from `from` (sortable, filterable); `model` is deferred —
      // sorting and table-local predicates compose into the `from` query,
      // which doesn't have it.
      expect(tableSort(snapshot.root!)?.columns).toEqual(['name', null]);
      expect(serializeCellFilters(snapshot.root!)).toEqual([
        [{ value: 'Alice', filter: 'table:Name = Alice', exclude: 'table:Name ≠ Alice' }, null],
      ]);

      engine.dispose();
    });

    test('an @expr/nest entry binds per-row sub-tables a cell plot can consume', async () => {
      // The spark-cell path end-to-end: one deferred query, nested by key,
      // joined one-row-per-key onto the rows; the block cell's row context
      // lifts the nested cell to a typed Table, and the plot mark reads it
      // by name (`from: 'series'` → context-bound table, no per-cell DB
      // query). An unmatched row lifts to a zero-row table with the same
      // columns — the sparkline renders blank, never errors.
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            {
              title: 'Trend',
              '@block/plot': {
                multi: {
                  compact: true,
                  chrome: false,
                  marks: [{ line_y: { from: 'series', x: 't', y: 'v' } }],
                },
              },
            },
          ],
          from: {
            '@expr/data_table': [
              { sid: 'a', name: 'Alice' },
              { sid: 'c', name: 'Cara' },
            ],
          },
          defer: {
            activity: {
              from: {
                '@expr/nest': {
                  from: {
                    '@expr/data_table': [
                      { sid: 'a', t: 1, v: 10 },
                      { sid: 'a', t: 2, v: 20 },
                      { sid: 'b', t: 1, v: 99 },
                    ],
                  },
                  by: 'sid',
                  into: 'series',
                },
              },
              on: 'sid',
            },
          },
        }),
      );

      const { rows } = tableChildren(snapshot.root!);
      const plots = rows.map((cells) => findNodeByType(cells[1], '@element/plot'));
      const samples = plots.map((plot) => {
        const { marks } = plot!.props as { marks: Array<{ table: Table }> };
        return marks[0].table.toRecords();
      });
      expect(samples).toEqual([
        [
          { t: 1, v: 10 },
          { t: 2, v: 20 },
        ],
        [],
      ]);

      engine.dispose();
    });

    test("the defer scope's `visible` overlay reaches a query nested inside @expr/nest", async () => {
      // Regression: operable compilers must forward their received context to
      // the wrapped `from` compile — otherwise a defer entry like
      // `@expr/nest([query referencing visible, …])` fails with an unknown
      // `visible` identifier. `@expr/get_context` binds through the same
      // context path the query compiler resolves table references from.
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        block('@block/table', {
          columns: [
            { title: 'Name', value: 'name' },
            {
              title: 'Self',
              '@block/plot': {
                multi: {
                  compact: true,
                  chrome: false,
                  marks: [{ dot: { from: 'self', x: 'n', y: 'n' } }],
                },
              },
            },
          ],
          from: { '@expr/data_table': [{ sid: 'a', name: 'Alice', n: 1 }] },
          defer: {
            self: {
              from: {
                '@expr/nest': [{ '@expr/get_context': 'visible' }, { by: 'sid', into: 'self' }],
              },
              on: 'sid',
            },
          },
        }),
      );

      const { rows } = tableChildren(snapshot.root!);
      const plot = findNodeByType(rows[0][1], '@element/plot');
      const { marks } = plot!.props as { marks: Array<{ table: Table }> };
      expect(marks[0].table.toRecords()).toEqual([{ name: 'Alice', n: 1 }]);

      engine.dispose();
    });
  });
});

/** Depth-first search of a snapshot subtree (children live inside props). */
function findNodeByType(node: SnapshotNode, type: string): SnapshotNode | null {
  if (node.type === type) {
    return node;
  }
  const walk = (value: unknown): SnapshotNode | null => {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = walk(item);
        if (found) {
          return found;
        }
      }
      return null;
    }
    if (value && typeof value === 'object') {
      const candidate = value as Partial<SnapshotNode>;
      if (typeof candidate.type === 'string' && 'props' in candidate) {
        return findNodeByType(candidate as SnapshotNode, type);
      }
      for (const inner of Object.values(value)) {
        const found = walk(inner);
        if (found) {
          return found;
        }
      }
      return null;
    }
    return null;
  };
  return walk(node.props);
}

test('unchanged table values retain row contexts while data and column selection update', async () => {
  const reduce = vi.spyOn(contextReducer, 'reduce');
  const engine = await createTestEngine();
  const input: BlockTableInput = {
    columns: [
      { title: 'Name', value: 'name' },
      { title: 'Greeting', block: { '@block/text': { text: { '@expr/get_context': 'name' } } } },
    ],
    from: { '@expr/data_table': [{ name: 'Alice' }] },
  };
  const rowRenders = () =>
    reduce.mock.calls.filter(([props]) => props.extend && 'name' in props.extend).length;
  try {
    const first = await renderUnwrappedAndSettle(engine, block('@block/table', input));
    const initialRenders = rowRenders();
    expect(initialRenders).toBeGreaterThan(0);
    const compact = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', { ...input, compact: true }),
    );
    expect(rowRenders()).toBe(initialRenders);
    expect(tableChildren(compact.root!).rows[0][1].props).toEqual(
      tableChildren(first.root!).rows[0][1].props,
    );

    const changed = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        ...input,
        from: { '@expr/data_table': [{ name: 'Bob' }] },
      }),
    );
    // The new value reaches the cell through the row's binding, so the row's
    // `@block/context` does not render again.
    expect(tableChildren(changed.root!).rows[0][1].props).toMatchObject({ text: 'Bob' });
    expect(rowRenders()).toBe(initialRenders);

    const selected = await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        ...input,
        displayed_columns: ['name'],
      }),
    );
    expect(
      tableChildren(selected.root!).rows.map((row) => row.map((cell) => cell.props?.text)),
    ).toEqual([['Alice']]);
  } finally {
    engine.dispose();
    reduce.mockRestore();
  }
});

test('a refreshed result reaches per-row expressions without creating them again', async () => {
  const tracked = countedExpression();
  const rows$ = new BehaviorSubject([
    { name: 'a', tone: 'success' },
    { name: 'b', tone: 'error' },
  ]);
  const engine = await createTestEngine(undefined, { '@expr/counted': tracked.type });
  engine.getRootContext().set('rows', rows$);
  // Each cell's text, with the value column's tone after a slash.
  const cells = () =>
    tableChildren(unwrapBoundary(engine.buildSnapshot().root!)).rows.map((row) =>
      row.map((cell) => {
        const props = cell.props as { text?: string; color?: string };
        return props.color === undefined ? props.text : `${props.text}/${props.color}`;
      }),
    );
  try {
    await renderUnwrappedAndSettle(
      engine,
      block('@block/table', {
        from: { '@expr/data_table': { '@expr/get_context': 'rows' } },
        columns: [
          { value: 'name', color: counted({ '@expr/get_context': 'tone' }) },
          { template: '{{name}}!' },
        ],
      }),
    );
    expect(cells()).toEqual([
      ['a/success', 'a!'],
      ['b/error', 'b!'],
    ]);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });

    rows$.next([
      { name: 'a', tone: 'warning' },
      { name: 'c', tone: 'error' },
    ]);
    await engine.waitUntilSettled();
    expect(cells()).toEqual([
      ['a/warning', 'a!'],
      ['c/error', 'c!'],
    ]);
    expect(tracked.log).toEqual({ created: 2, subscribed: 2 });
  } finally {
    engine.dispose();
  }
});
