import { firstValueFrom, type Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { registerProbeExpression } from '../../testing/probe_expression.ts';
import { lowerNodeQuery } from '../../../../testing/node_query_sql.ts';
import { StructuredNodeQueryNode } from '../query/node_query.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';
import { toDataTableExpression } from './data_table_compiler.ts';

describe('@expr/data_table instance', () => {
  test('lifts expression values and reuses a child when its input is unchanged', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/data_table']);
    const log = await registerProbeExpression(registry);
    const instance = env.create('@expr/data_table');
    const probe = { '@expr/probe': 'rows' };
    instance.next(probe);
    const received: unknown[] = [];
    const subscription = (instance.output$ as Observable<Table>).subscribe((table) =>
      received.push(table.toRecords()),
    );
    instance.next({ '@expr/probe': 'rows' });
    instance.next([{ value: 1 }]);
    instance.next(probe);
    subscription.unsubscribe();
    instance.dispose();

    expect({ received, ...log }).toEqual({
      received: [[{ value: 'rows' }], [{ value: 1 }], [{ value: 'rows' }]],
      created: { rows: 2 },
      subscribed: { rows: 2 },
    });
  });
});

test('@expr/data_table preserves bigint values in scalars and rows', async () => {
  const { hooks } = await createCompilerEnv(['@expr/literal', '@expr/data_table']);
  let scalar$!: Observable<Table>;
  let rows$!: Observable<Table>;
  hooks.cycle(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    scalar$ = compile<Table>(
      {
        '@expr/data_table': { '@expr/literal': 9007199254740993n },
      },
      compilationContext,
    );
    rows$ = compile<Table>(
      {
        '@expr/data_table': {
          '@expr/literal': [{ value: 9007199254740995n }],
        },
      },
      compilationContext,
    );
  });

  expect((await firstValueFrom(scalar$)).toRecords()).toEqual([{ value: 9007199254740993n }]);
  expect((await firstValueFrom(rows$)).toRecords()).toEqual([{ value: 9007199254740995n }]);
  hooks.dispose();
});

test('table references of one name bind one prepared body', () => {
  const ambient = { timezone: 'UTC', roundTimerange: false } as const;
  const lowered = (name: string) => {
    const query = toDataTableExpression(name)['@expr/data_table'];
    if (!StructuredNodeQueryNode.is(query)) {
      throw new Error('expected a node query');
    }
    const { node } = lowerNodeQuery(query, ambient, testDialect);
    if (!QueryInvocationNode.is(node)) {
      throw new Error('expected an invocation');
    }
    return node;
  };
  const [first, second, other] = [lowered('spans'), lowered('spans'), lowered('logs')];
  expect({
    prepared: second.prepared === first.prepared && other.prepared === first.prepared,
    // The relation leaf belongs to the render, so no table stores it and each lowering builds its own.
    relation: second.arguments[1] === first.arguments[1],
    sql: [testDialect.render(first).sql, testDialect.render(other).sql],
  }).toEqual({
    prepared: true,
    relation: false,
    sql: ['SELECT * FROM spans', 'SELECT * FROM logs'],
  });
});

describe('@expr/data_table evaluation', () => {
  test('evaluate() gives the first value or error of the stream', async () => {
    const { env } = await createInstanceEnv(['@expr/data_table', '@expr/literal']);
    const records = (value: Table) => value.toRecords();
    const outcomes = await Promise.all([
      evaluateSlotBothWays(env, { '@expr/data_table': [{ a: 1 }, { a: 2 }] }, records),
      evaluateSlotBothWays(env, { '@expr/data_table': { '@expr/literal': [{ a: 3 }] } }, records),
      evaluateSlotBothWays(env, { '@expr/data_table': { '@expr/literal': Symbol('x') } }),
    ]);
    expect({ values: outcomes.slice(0, 2), failed: 'error' in outcomes[2] }).toEqual({
      values: [{ value: [{ a: 1 }, { a: 2 }] }, { value: [{ a: 3 }] }],
      failed: true,
    });
  });
});
