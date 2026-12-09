import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { ExprStructQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/struct_query/struct_query_schema.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { evaluateSlotBothWays } from '../../testing/evaluate_both_ways.ts';

const TYPES = [
  '@expr/struct/query',
  '@expr/resolve',
  '@expr/get_context',
  '@expr/get',
  '@expr/case',
];

const source = { '@expr/get_context': 'source' } as const;

describe('@expr/struct/query', () => {
  test.each<[string, ExprStructQueryInput, unknown]>([
    ['expression', { expression: source }, 'system.query_log'],
    ['identifier', { identifier: source }, { identifier: 'system.query_log' }],
    [
      'table_function',
      {
        table_function: {
          name: { '@expr/get_context': 'function' },
          arguments: ['_cluster_name', source],
        },
      },
      {
        table_function: {
          name: 'clusterAllReplicas',
          arguments: ['_cluster_name', 'system.query_log'],
        },
      },
    ],
    [
      'query',
      { query: { from: source, select: 'count()' } },
      { query: { from: 'system.query_log', select: 'count()' } },
    ],
    [
      'unbound_query',
      { unbound_query: { from: source } },
      { unbound_query: { from: 'system.query_log' } },
    ],
    [
      'select',
      { select: ['*', { as: { host: { '@expr/get_context': 'host' } } }] },
      ['*', { as: { host: 'FQDN()' } }],
    ],
    ['sort', { sort: ['Timestamp', { desc: {} }] }, ['Timestamp', { desc: {} }]],
  ])('returns the %s part with its expressions resolved', async (_kind, input, expected) => {
    const { env, context } = await createInstanceEnv(TYPES);
    context.set('source', new BehaviorSubject<unknown>('system.query_log'));
    context.set('function', new BehaviorSubject<unknown>('clusterAllReplicas'));
    context.set('host', new BehaviorSubject<unknown>('FQDN()'));
    expect(await evaluateSlotBothWays(env, { '@expr/struct/query': input })).toEqual({
      value: expected,
    });
  });

  test.each([
    [
      'default',
      {
        table_function: {
          name: 'clusterAllReplicas',
          arguments: ['_cluster_name', "merge('system', '^query_log$')"],
        },
      },
    ],
    ['none', "merge('system', '^query_log$')"],
  ])('a case branch for cluster %j builds the source it selects', async (cluster, expected) => {
    const { env, context } = await createInstanceEnv(TYPES);
    context.set('source', new BehaviorSubject<unknown>("merge('system', '^query_log$')"));
    context.set('cluster', new BehaviorSubject<unknown>(cluster));
    const outcome = await evaluateSlotBothWays(env, {
      '@expr/case': {
        lookup: {
          from: { '@expr/get': 'cluster' },
          cases: { none: source },
          default: {
            '@expr/struct/query': {
              table_function: { name: 'clusterAllReplicas', arguments: ['_cluster_name', source] },
            },
          },
        },
      },
    });
    expect(outcome).toEqual({ value: expected });
  });
});
