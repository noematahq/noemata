import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';

/** Checks CTE bodies against their enclosing recursive query schema.
 */
describe('structured-query with-clause schema', () => {
  const validator = blocksDocument.toValidator({ root: exprQuerySchema });
  const valid = (body: unknown): boolean => validator.validate({ '@expr/query': body }).valid;

  test.each([
    [
      'a CTE with a nested @expr/query body',
      {
        with: {
          pids: { cte: { '@expr/query': { select: { as: { pid: 'pid' } }, from: 'processes' } } },
        },
        from: 'pids',
      },
    ],
    ['a CTE with a raw SQL body', { with: { pids: { cte: 'SELECT 1' } }, from: 'pids' }],
    [
      'a CTE with a `{ sql }` fragment body',
      { with: { pids: { cte: { sql: 'SELECT 1' } } }, from: 'pids' },
    ],
    [
      'a materialized CTE',
      { with: { pids: { cte: 'SELECT 1', materialized: true } }, from: 'pids' },
    ],
    ['a CSE entry', { with: { total: { cse: 'count()' } }, from: 't' }],
    [
      'mixed CSE and CTE entries',
      { with: { total: { cse: 'count()' }, pids: { cte: 'SELECT 1' } }, from: 'pids' },
    ],
    [
      'a CTE joined back to the driving relation',
      {
        with: { pids: { cte: { '@expr/query': { from: 'processes' } } } },
        from: 'pids',
        as: 'parent',
        left_join: { from: 'pids', as: 'child', on: 'parent.pid = child.ppid' },
      },
    ],
  ])('@expr/query accepts %s', (_label, body) => {
    expect(valid(body)).toBe(true);
  });

  test.each([
    ['a non-object entry', { with: { pids: 'SELECT 1' }, from: 'pids' }],
    ['an entry with neither cte nor cse', { with: { pids: { bogus: 1 } }, from: 'pids' }],
    ['an entry with both cte and cse', { with: { p: { cte: 'SELECT 1', cse: 'x' } }, from: 'p' }],
    ['a CTE entry with a stray key', { with: { p: { cte: 'SELECT 1', bogus: 1 } }, from: 'p' }],
    ['a non-query cte body', { with: { pids: { cte: 123 } }, from: 'pids' }],
    [
      'materialized: false',
      { with: { pids: { cte: 'SELECT 1', materialized: false } }, from: 'pids' },
    ],
    [
      'materialized on a CSE entry',
      { with: { total: { cse: 'count()', materialized: true } }, from: 't' },
    ],
    [
      'a malformed nested query in a cte body',
      {
        with: { pids: { cte: { '@expr/query': { select: { as: { pid: 'pid' } } } } } },
        from: 'pids',
      },
    ],
  ])('@expr/query rejects %s', (_label, body) => {
    expect(valid(body)).toBe(false);
  });
});
