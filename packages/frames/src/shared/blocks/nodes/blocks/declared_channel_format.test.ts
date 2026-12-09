import { dictionary, uint8, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ScalarFixture } from '../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../view/model/parameterized_view_node.ts';
import { parameterizedViewOf } from '../../../testing/view_fixtures.ts';
import type { SnapshotNode } from '../../runtime/snapshot.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../runtime/timerange_context.ts';
import { createMockFrameRuntime } from '../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../testing/create_test_engine.ts';
import { declaredChannelFormat } from './declared_channel_format.ts';

/**
 * A view declaring a formatted measure (`Cpu`) and an unformatted dimension
 * (`Pod`), plus a categorical column carrying a numeric-looking format
 * (`Tier`) — the case a colour scale must not reformat.
 */
const VIEW: ParameterizedViewNode = parameterizedViewOf({
  metrics: {
    table: 'metrics',
    scalars: new Map<string, ScalarFixture>([
      ['Cpu', { title: 'CPU', expression: 'Cpu', format: 'percent' }],
      ['Pod', { title: 'Pod', expression: 'Pod' }],
      ['Tier', { title: 'Tier', expression: 'Tier', format: 'bytes' }],
    ]),
  },
});

const ROWS = Table.fromArrays({
  Pod: ['a', 'b'],
  Tier: ['1024', '2048'],
  Cpu: [0.4, 0.6],
  Start: [0, 10],
  End: [100, 80],
});

/** Render a block over a query whose result carries the view's declarations. */
async function renderOverView(block: Block): Promise<SnapshotNode> {
  const db = createMockFrameRuntime({ view: VIEW, engine: { query: async () => ROWS } });
  const engine = await createTestEngine(undefined, undefined, undefined, db);
  const snapshot = await renderUnwrappedAndSettle(engine, {
    '@block/context': {
      extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
      ...block,
    },
  } as Block);
  engine.dispose();
  return snapshot.root!;
}

const FROM = { '@expr/query': 'SELECT Pod, Tier, Cpu, Start, End FROM metrics' };

describe('a colour- or value-encoded measure takes its declared format', () => {
  test('@block/waffle colours by the measure', async () => {
    const root = await renderOverView({
      '@block/waffle': { from: FROM, entity: 'Pod', color: 'Cpu' },
    });

    expect(root.props!.colorKind).toBe('numeric');
    expect(root.props!.colorFormat).toBe('percent');
  });

  test('@block/waffle leaves a categorical colour column alone', async () => {
    const root = await renderOverView({
      '@block/waffle': { from: FROM, entity: 'Pod', color: 'Tier' },
    });

    expect(root.props!.colorKind).toBe('categorical');
    expect(root.props!.colorFormat).toBeUndefined();
  });

  test('@block/treemap sizes and colours by the measure', async () => {
    const root = await renderOverView({
      '@block/treemap': { from: FROM, group: 'Pod', value: 'Cpu', color: 'Cpu' },
    });

    expect(root.props!.valueFormat).toBe('percent');
    expect(root.props!.colorFormat).toBe('percent');
  });

  test('@block/arc sizes by the measure', async () => {
    const root = await renderOverView({
      '@block/arc': { pie: { from: FROM, group: 'Pod', value: 'Cpu' } },
    });

    expect(root.props!.valueFormat).toBe('percent');
  });

  test('@block/waterfall colours its spans by the measure', async () => {
    const root = await renderOverView({
      '@block/waterfall': {
        from: FROM,
        x1: 'Start',
        x2: 'End',
        y: 'Pod',
        label: 'Pod',
        color: 'Cpu',
      },
    });

    expect(root.props!.colorChannel).toMatchObject({ kind: 'numeric', format: 'percent' });
  });

  test('an authored scale format wins', async () => {
    const root = await renderOverView({
      '@block/treemap': {
        from: FROM,
        group: 'Pod',
        value: 'Cpu',
        scales: { value: { format: 'number' } },
      },
    });

    expect(root.props!.valueFormat).toBe('number');
  });
});

test('a dictionary column takes its declared format when its values are numeric', () => {
  const table = Table.fromArrays(
    { Errors: [0, 1], Tier: ['1024', '2048'] },
    { types: { Errors: dictionary(uint8()), Tier: dictionary(utf8()) } },
  ).withColumnMeta({ Errors: { format: 'number' }, Tier: { format: 'bytes' } });
  expect({
    Errors: declaredChannelFormat(table, 'Errors'),
    Tier: declaredChannelFormat(table, 'Tier'),
  }).toEqual({ Errors: 'number', Tier: undefined });
});
