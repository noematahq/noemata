import { describe, expect, it, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { withMeasurementSettings } from './measured_engine.ts';
import type { QueryOptions } from './query_options.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

describe('withMeasurementSettings', () => {
  it('adds the measurement settings to direct queries and planned executions', async () => {
    const query = vi.fn(async (_query: QueryFragment, _options?: QueryOptions) => []);
    const mock = createMockDBEngine({ query });
    const engine = withMeasurementSettings({
      ...mock,
      dialect: 'generic',
      measurementSettings: { use_query_cache: 0 },
    });
    const signal = new AbortController().signal;
    await engine.query(
      { sql: 'SELECT 1', parameters: {} },
      { kind: 'panel', signal, settings: { generic: { max_execution_time: 1 } } },
    );
    await firstValueFrom(
      engine.execute(
        engine.plan(engine.compileStatement(EMPTY_VIEW, q.uncached.syntax.statement('SELECT 2')), {
          closed: true,
        }),
        {
          settings: { generic: { use_query_cache: 1 } },
        },
      ),
    ).catch(() => undefined);
    expect(query.mock.calls.map(([, options]) => options?.settings)).toEqual([
      { generic: { use_query_cache: 0, max_execution_time: 1 } },
      { generic: { use_query_cache: 1 } },
    ]);
  });
});
