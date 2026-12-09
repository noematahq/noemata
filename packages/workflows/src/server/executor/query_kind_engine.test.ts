import { describe, expect, it, vi } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { q } from '@noemata/sql/query_node.ts';
import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { firstValueWithAbort } from '@noemata/frames/shared/blocks/util/first_value_with_abort.ts';
import type { QueryOptions } from '@noemata/frames/shared/db/query_options.ts';
import { buildView, tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import {
  emptyViewInstance,
  ViewInstanceNode,
} from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { ViewInvocationNode } from '@noemata/frames/shared/view/model/view_invocation_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { withQueryKind } from './query_kind_engine.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

describe('withQueryKind', () => {
  it('forwards manual-plan parameters while overriding the query kind and lifetime', () => {
    const inner = createMockDBEngine({});
    const plan = publishBoundInMemoryPlan({
      source: { external_table: { name: 't', alias: null } },
      operations: [],
    });
    const tables = new Map([['t', Table.fromArrays({ value: [1] })]]);
    const parameters = [123];
    const execute = vi.spyOn(inner, 'executeInMemory');
    const lifetime = new DisposableStack();
    withQueryKind(inner, 'workflow', lifetime).executeInMemory(plan, tables, {
      kind: 'panel',
      parameters,
    });
    expect(execute).toHaveBeenCalledWith(plan, tables, { kind: 'workflow', parameters, lifetime });
  });
  it('overrides the declared kind on a direct query and forwards everything else', async () => {
    const seen: QueryOptions[] = [];
    const inner = createMockDBEngine({
      query: async (_query, options) => {
        seen.push(options!);
        return [];
      },
    });

    const wrapped = withQueryKind(inner, 'action', null);
    const signal = new AbortController().signal;
    await wrapped.query('SELECT 1', { kind: 'panel', format: 'json', signal });

    expect(wrapped.dialect).toBe('clickhouse');
    expect(seen).toEqual([{ kind: 'action', format: 'json', signal }]);
  });

  it('runs every plan the engine executes under the kind', async () => {
    const signal = new AbortController().signal;
    const kinds: string[] = [];
    const inner = createMockDBEngine({
      query: async (_query, options) => {
        kinds.push(options!.kind);
        return Table.fromArrays({});
      },
    });
    const wrapped = withQueryKind(inner, 'workflow', null);

    const view = buildView({ tables: { logs: tableBinding({ table: 'otel_logs' }) } });
    await firstValueWithAbort(
      wrapped.execute(
        wrapped.plan(
          wrapped.compileStatement(
            await wrapped.discover(
              new ViewInstanceNode(ViewInvocationNode.unrouted(view), null, TEST_NODE_HOST),
            ),
            q.uncached.syntax.statement('SELECT 1 FROM logs'),
          ),
          { closed: true },
        ),
      ),
      signal,
    );
    await firstValueWithAbort(
      wrapped.execute(
        wrapped.plan(
          wrapped.compileStatement(
            await wrapped.discover(EMPTY_VIEW),
            q.uncached.syntax.statement('SELECT 2'),
          ),
          { closed: true },
        ),
      ),
      signal,
    );

    expect(kinds).toEqual(['workflow', 'workflow']);
  });
});
