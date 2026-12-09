import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { BLOCK_CONTEXT } from '../../../runtime/node.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { createBlockRegistry } from '../../../registry/create_block_registry.ts';
import {
  createExpressionRegistry,
  LAZY_EXPRESSION_TYPES,
} from '../../../registry/create_expression_registry.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import { findSnapshotNode } from '../../testing/find_snapshot_node.ts';
import { createSeededEngine } from '../../testing/seed_root_frame_runtime.ts';

describe('usePagedQuery', () => {
  // The browser preloads only expression types authored by the frame. The
  // first paginated table can suspend while the registry loads the compiler
  // for its count and slice queries.
  test('runs a failing `from` query once when the first render waits for a compiler', async () => {
    const executed: string[] = [];
    const runtime = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          executed.push(toFragmentObject(query).sql);
          await new Promise((resolve) => setTimeout(resolve, 20));
          throw new Error('Timeout exceeded: elapsed 20 ms, maximum: 20 ms');
        },
      },
    });
    const blocks = createBlockRegistry();
    const expressions = createExpressionRegistry();
    await Promise.all([
      blocks.preload([BLOCK_CONTEXT, '@block/table']),
      expressions.preload(
        expressions
          .types()
          .filter((type) => !LAZY_EXPRESSION_TYPES.has(type) && type !== '@expr/unbound_query'),
      ),
    ]);
    const engine = createSeededEngine(runtime, { reducer: blocks, compiler: expressions });

    engine.render({
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
        block: {
          '@block/table': {
            from: {
              '@expr/query': {
                sql: 'SELECT n FROM numbers',
                timeout: { ms: 20, on_timeout: 'reject' },
              },
            },
            columns: [{ title: 'N', value: 'n' }],
          },
        },
      },
    } as AbstractBlock);
    await engine.waitUntilSettled();

    expect({ executed, errors: engine.buildSnapshot().errorCount }).toEqual({
      executed: [expect.stringContaining('SELECT n FROM numbers')],
      errors: 1,
    });
    engine.dispose();
  });

  // A guide cell can read a table through an `extend` entry. When that
  // entry's query fails, the paginated block must report the error.
  test.each([
    ['@block/table', { '@block/table': { from: 'rows', columns: [{ title: 'N', value: 'n' }] } }],
    [
      '@block/pagination',
      {
        '@block/pagination': {
          data: { query: { from: 'rows' } },
          displayed: { '@expr/context_state': 'displayed' },
        },
      },
    ],
  ])('%s reports errors from failed `extend` queries used as `from`', async (type, block) => {
    const executed: string[] = [];
    const runtime = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          executed.push(toFragmentObject(query).sql);
          throw new Error("Unknown table expression identifier 'missing'");
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));

    engine.render({
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } },
          rows: { '@expr/query': 'SELECT n FROM missing' },
        },
        ...block,
      },
    } as AbstractBlock);
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    const node = findSnapshotNode(snapshot.root, type);
    expect({
      settled: snapshot.settled,
      executed,
      suspended: node?.suspended ?? false,
      error: node?.error?.summary,
    }).toEqual({
      settled: true,
      executed: [expect.stringContaining('SELECT n FROM missing')],
      suspended: false,
      error: "Unknown table expression identifier 'missing'",
    });
    engine.dispose();
  });
});
