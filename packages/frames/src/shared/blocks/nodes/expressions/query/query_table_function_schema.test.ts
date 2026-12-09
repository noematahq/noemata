import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';

describe('structured-query table function schema', () => {
  const validator = blocksDocument.toValidator({ root: exprQuerySchema });
  const valid = (body: unknown): boolean => validator.validate({ '@expr/query': body }).valid;
  const merge = { table_function: { name: 'merge', arguments: ["'system'", "'^query_log$'"] } };

  test.each([
    ['a call as text', { from: "merge('system', '^query_log$')" }],
    ['a `{ table_function }` call', { from: merge }],
    [
      'a nested call and an identifier argument',
      {
        from: {
          table_function: { name: 'clusterAllReplicas', arguments: ['_cluster_name', merge] },
        },
      },
    ],
    ['a call in a join target', { from: 'spans', as: 's', cross_join: { from: merge, as: 'q' } }],
    ['a call as a union arm', { union_all: [merge, 'spans'] }],
  ])('@expr/query accepts %s', (_label, body) => {
    expect(valid(body)).toBe(true);
  });

  test.each([
    ['a call without arguments', { from: { table_function: { name: 'merge' } } }],
    [
      'a name that is not an identifier',
      { from: { table_function: { name: 'a.b', arguments: [] } } },
    ],
    [
      'an unknown key beside the call',
      { from: { table_function: { name: 'numbers', arguments: ['1'], alias: 'n' } } },
    ],
  ])('@expr/query rejects %s', (_label, body) => {
    expect(valid(body)).toBe(false);
  });
});
