import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type {
  WaffleCell,
  WaffleGroup,
} from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';

/** Compact readable projection for `.toEqual` assertions. */
function serializeCells(cells: WaffleCell[]) {
  return cells.map((cell) => `${cell.group ?? '·'}/${cell.label}`);
}

describe('@block/waffle', () => {
  test('builds sorted cells, groups, and channel props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: {
          '@expr/data_table': [
            { pod: 'a', ns: 'small', cpu: 5, share: 0.5 },
            { pod: 'b', ns: 'big', cpu: 1, share: 0.1 },
            { pod: 'c', ns: 'big', cpu: 9, share: 2 },
          ],
        },
        entity: 'pod',
        group: 'ns',
        color: 'cpu',
        fill: 'share',
        scales: { color: { type: 'threshold', domain: [2, 6], format: 'percent' } },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/waffle');
    const props = root.props!;
    expect(serializeCells(props.cells as WaffleCell[])).toEqual(['big/c', 'big/b', 'small/a']);
    expect(props.groups as WaffleGroup[]).toEqual([
      { name: 'big', count: 2 },
      { name: 'small', count: 1 },
    ]);
    expect(props.shape).toBe('hex');
    expect(props.gap).toBe(0);
    expect(props.fillOrigin).toBe('bottom');
    expect(props.totalCount).toBe(3);
    expect(props.colorColumn).toBe('cpu');
    expect(props.fillColumn).toBe('share');
    expect(props.colorKind).toBe('numeric');
    expect(props.colorFormat).toBe('percent');
    expect(props.colorScale).toEqual({ type: 'threshold', domain: [2, 6], format: 'percent' });
    expect((props.cells as WaffleCell[])[0].fillFraction).toBe(1);
    expect(props.onCellClick).toBeUndefined();
    const children = (props.children ?? {}) as { detail?: unknown; cellLinks?: unknown };
    expect(children.detail ?? null).toBeNull();
    expect(children.cellLinks ?? null).toBeNull();

    engine.dispose();
  });

  test('color and fill labels come from the titles the view declares', async () => {
    const dataTable = Table.fromArrays({ Cell: ['a'], Tone: ['critical'], Share: [0.5], Raw: [1] });
    const view: ParameterizedViewNode = parameterizedViewOf({
      cells: {
        table: 'cells',
        timestamp: q.cached.syntax.expression('Timestamp'),
        scalars: new Map([
          ['Tone', { title: 'Severity', expression: 'Tone' }],
          ['Share', { title: 'Open share', expression: 'Share' }],
        ]),
      },
    });
    const db = createMockFrameRuntime({ view, engine: { query: async () => dataTable } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
        '@block/waffle': {
          from: { '@expr/query': 'SELECT Cell, Tone, Share, Raw FROM cells' },
          entity: 'Cell',
          color: 'Tone',
          fill: 'Share',
        },
      },
    });

    const props = snapshot.root!.props!;
    expect(props.colorColumn).toBe('Tone');
    expect(props.colorLabel).toBe('Severity');
    expect(props.fillColumn).toBe('Share');
    expect(props.fillLabel).toBe('Open share');

    engine.dispose();
  });

  test('a peek trigger gives each cell a link and an activation', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: { '@expr/data_table': [{ pod: 'a' }] },
        entity: 'pod',
        cell_trigger: {
          peek: {
            link: { to: { '@expr/handlebars': 'https://pods.example/{{pod}}' } },
            click: { '@block/drawer': { title: 'Pod' } },
          },
        },
      },
    });

    const props = snapshot.root!.props!;
    const { cellLinks } = props.children as { cellLinks: SnapshotNode[] | null };
    expect(cellLinks?.map((node) => node.props!.to)).toEqual([{ url: 'https://pods.example/a' }]);
    expect(typeof props.onCellClick).toBe('function');
    expect(props.cellAriaHasPopup).toBe('dialog');
    engine.dispose();
  });

  test('link mode desugars one resolved anchor per cell', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: {
          '@expr/data_table': [
            { pod: 'a', cpu: 2 },
            { pod: 'b', cpu: 1 },
          ],
        },
        entity: 'pod',
        color: 'cpu',
        cell_trigger: { link: { to: { '@expr/handlebars': 'https://pods.example/{{pod}}' } } },
      },
    });

    const props = snapshot.root!.props!;
    const cells = props.cells as WaffleCell[];
    const { cellLinks } = props.children as { cellLinks: SnapshotNode[] | null };
    expect(cellLinks).not.toBeNull();
    expect(cellLinks!.length).toBe(cells.length);
    const anchors = cellLinks!.map((node, i) => ({
      cell: cells[i].entity,
      type: node.type,
      to: node.props!.to,
    }));
    expect(anchors).toEqual([
      { cell: 'a', type: '@element/link', to: { url: 'https://pods.example/a' } },
      { cell: 'b', type: '@element/link', to: { url: 'https://pods.example/b' } },
    ]);
    engine.dispose();
  });

  test('a group link resolves one inline anchor per group against its first row', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: {
          '@expr/data_table': [
            { pod: 'a', ns: 'x', cpu: 2 },
            { pod: 'b', ns: 'x', cpu: 1 },
            { pod: 'c', ns: 'y', cpu: 3 },
          ],
        },
        entity: 'pod',
        group: 'ns',
        color: 'cpu',
        group_trigger: {
          link: { to: { '@expr/handlebars': 'https://ns.example/{{ns}}/{{pod}}' } },
        },
      },
    });

    const props = snapshot.root!.props!;
    const groups = props.groups as WaffleGroup[];
    const { groupLinks } = props.children as { groupLinks: SnapshotNode[] | null };
    expect(groupLinks!.map((node, i) => ({ group: groups[i].name, to: node.props!.to }))).toEqual([
      { group: 'x', to: { url: 'https://ns.example/x/a' } },
      { group: 'y', to: { url: 'https://ns.example/y/c' } },
    ]);
    expect(JSON.stringify(groupLinks![0])).toContain('"size":"xs"');
    expect(props.onGroupClick).toBeUndefined();
    engine.dispose();
  });

  test('a group click opens the group-scoped detail surface', async () => {
    const engine = await createTestEngine();
    const block = {
      '@block/waffle': {
        from: {
          '@expr/data_table': [
            { pod: 'a', ns: 'x' },
            { pod: 'b', ns: 'y' },
          ],
        },
        entity: 'pod',
        group: 'ns',
        group_trigger: {
          click: {
            '@block/drawer': {
              title: { '@expr/handlebars': 'Namespace {{ns}}' },
              '@block/text': 'detail',
            },
          },
        },
      },
    } as const;
    let snapshot = await renderUnwrappedAndSettle(engine, block);
    const props = snapshot.root!.props!;
    expect(props.groupAriaHasPopup).toBe('dialog');
    (props.onGroupClick as (group: string) => void)('y');
    snapshot = await renderUnwrappedAndSettle(engine, block);
    const { groupDetail } = snapshot.root!.props!.children as { groupDetail: SnapshotNode | null };
    expect(JSON.stringify(groupDetail)).toContain('Namespace y');
    engine.dispose();
  });

  test('click mode renders the cell-scoped detail surface on click', async () => {
    const engine = await createTestEngine();
    const block = {
      '@block/waffle': {
        from: {
          '@expr/data_table': [
            { pod: 'a', ns: 'x' },
            { pod: 'b', ns: 'y' },
          ],
        },
        entity: 'pod',
        group: 'ns',
        cell_trigger: {
          click: {
            '@block/drawer': {
              title: { '@expr/handlebars': 'Pod {{pod}}' },
              '@block/text': 'detail',
            },
          },
        },
      },
    } as const;
    let snapshot = await renderUnwrappedAndSettle(engine, block);

    const props = snapshot.root!.props!;
    expect(typeof props.onCellClick).toBe('function');
    expect(props.cellAriaHasPopup).toBe('dialog');
    expect(((props.children ?? {}) as { detail?: unknown }).detail ?? null).toBeNull();

    const cells = props.cells as WaffleCell[];
    (props.onCellClick as (id: string) => void)(cells[0].id);
    snapshot = await renderUnwrappedAndSettle(engine, block);
    const detail = (snapshot.root!.props!.children as { detail: SnapshotNode | null }).detail;
    expect(detail).not.toBeNull();
    expect(JSON.stringify(detail)).toContain(`Pod ${cells[0].entity}`);
    engine.dispose();
  });

  test('empty result carries the authored empty message', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: { '@expr/data_table': [] },
        entity: 'pod',
        empty: 'No pods in this window.',
      },
    });

    const props = snapshot.root!.props!;
    expect(props.cells).toEqual([]);
    expect(props.totalCount).toBe(0);
    const children = props.children as { empty?: { props?: { message?: string } } };
    expect(children.empty?.props?.message).toBe('No pods in this window.');
    engine.dispose();
  });

  test('forwards cell_gap and the fill origin', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: { '@expr/data_table': [{ pod: 'a', share: 0.3 }] },
        entity: 'pod',
        fill: { expression: 'share', origin: 'center' },
        cell_gap: 6,
        shape: 'square',
      },
    });
    const props = snapshot.root!.props!;
    expect(props.gap).toBe(6);
    expect(props.fillOrigin).toBe('center');
    expect(props.shape).toBe('square');
    engine.dispose();
  });

  test('forwards `legend`, defaulting to true', async () => {
    const engine = await createTestEngine();
    const shown = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: { '@expr/data_table': [{ pod: 'a', share: 0.3 }] },
        entity: 'pod',
      },
    });
    expect(shown.root!.props!.legend).toBe(true);

    const hidden = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': {
        from: { '@expr/data_table': [{ pod: 'a', share: 0.3 }] },
        entity: 'pod',
        legend: { '@expr/literal': false },
      },
    });
    expect(hidden.root!.props!.legend).toBe(false);
    engine.dispose();
  });

  test('reacts to prop changes', async () => {
    const engine = await createTestEngine();
    const from = {
      '@expr/data_table': [
        { pod: 'a', cpu: 1, mem: 9 },
        { pod: 'b', cpu: 2, mem: 3 },
      ],
    };
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': { from, entity: 'pod', color: 'cpu' },
    });
    expect((snapshot.root!.props!.cells as WaffleCell[]).map((cell) => cell.label)).toEqual([
      'b',
      'a',
    ]);

    snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waffle': { from, entity: 'pod', color: 'mem' },
    });
    const props = snapshot.root!.props!;
    expect((props.cells as WaffleCell[]).map((cell) => cell.label)).toEqual(['a', 'b']);
    expect(props.colorColumn).toBe('mem');
    engine.dispose();
  });
});
