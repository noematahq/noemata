import { describe, expect, test } from 'vitest';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

/** One row per resource use; `StoredBytes` is inferred as Float64. */
const resource = {
  Name: ['a', 'a', 'b'],
  PlanKey: ['p1', 'p2', 'p1'],
  StoredBytes: [10.5, 10.5, 20.25],
  QueryCount: [1.5, 2, 3],
};

/** Renders `query` over `resource` in memory and returns the text of one result column. */
async function renderColumn(query: Record<string, unknown>, column: string) {
  const engine = await createTestEngine(undefined, undefined, undefined, createMockFrameRuntime());
  const snapshot = await renderAndSettle(engine, {
    '@block/context': {
      extend: {
        resource: { '@expr/data_table': resource },
        result: { '@expr/query': { from: { '@expr/get': 'resource' }, ...query } },
      },
      block: { '@block/text': { text: { '@expr/get': `result.${column}` } } },
    },
  });
  engine.dispose();
  return snapshot.root?.props?.text;
}

describe('structured @expr/query over an in-memory table', () => {
  test('groups by a Float64 column', async () => {
    const query = {
      select: ['StoredBytes', { as: { Queries: 'sum(QueryCount)' } }],
      group_by: ['StoredBytes'],
    };
    expect(await renderColumn(query, 'StoredBytes')).toBe('10.5,20.25');
    expect(await renderColumn(query, 'Queries')).toBe('3.5,3');
  });

  test('counts distinct values per group', async () => {
    const query = {
      select: ['Name', { as: { Plans: 'count(DISTINCT PlanKey)' } }],
      group_by: ['Name'],
    };
    expect(await renderColumn(query, 'Plans')).toBe('2,1');
  });
});
