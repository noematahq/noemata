import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads } from '../testing/bound_root_reads.ts';
import { resultOrdering } from './result_ordering.ts';

const level = q.uncached.select({
  items: [q.uncached.selectStar()],
  from: q.uncached.ident('t'),
  order_by: [
    q.uncached.sort(q.uncached.ident('a'), { direction: { desc: {} }, nulls: { first: {} } }),
    q.uncached.sort(q.uncached.syntax.expression('b')),
    q.uncached.sort(q.uncached.call('lower', [q.uncached.ident('c')])),
    q.uncached.sort(q.uncached.ident('d')),
  ],
});

describe('resultOrdering', () => {
  test('reads the root ORDER BY up to the first key that is not a column name, also through a SELECT * wrap', () => {
    const keys = [
      { column: 'a', direction: 'desc', nulls: 'first' },
      { column: 'b', direction: 'asc' },
    ];
    const wrapped = q.uncached.select({ items: [q.uncached.selectStar()], from: level });
    const filtered = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: level,
      where: q.uncached.syntax.expression('a > 0'),
    });
    expect({
      level: resultOrdering(level),
      wrapped: resultOrdering(wrapped),
      filtered: resultOrdering(filtered),
    }).toEqual({ level: keys, wrapped: keys, filtered: [] });
  });
});

describe('resultOrdering through template invocations', () => {
  const ident = (name: string) => q.uncached.ident(name);
  /** A select ordered by `key`, a fixed column, and then a list slot of sorts. */
  const ordered = q.template(
    'statement',
    { key: 'expression', sorts: { list: 'sort' }, where: { optional: 'expression' } },
    ({ key, sorts, where }, tq) =>
      tq.select({
        items: [tq.selectStar()],
        from: tq.ident('t'),
        where,
        order_by: [tq.sort(key, { direction: { desc: {} } }), tq.sort(tq.ident('fixed')), sorts],
      }),
  );
  const wrap = q.template('statement', { level: 'relation' }, ({ level }, tq) =>
    tq.select({ items: [tq.selectStar()], from: level }),
  );

  test('reads sorts in slot values and nested invocations as the plain tree does', () => {
    const invocations = {
      slots: ordered.bind({
        key: ident('k'),
        sorts: [q.uncached.sort(ident('s'))],
        where: undefined,
      }),
      nested: wrap.bind({
        level: ordered.bind({ key: ident('n'), sorts: [], where: ident('w') }),
      }),
    };
    const { result, rootReads } = countBoundRootReads(() =>
      Object.fromEntries(
        Object.entries(invocations).map(([name, node]) => [name, resultOrdering(node)]),
      ),
    );
    expect({ result, rootReads }).toEqual({
      result: Object.fromEntries(
        Object.entries(invocations).map(([name, node]) => [
          name,
          resultOrdering(expandInvocations(node)),
        ]),
      ),
      rootReads: 0,
    });
    expect(result.slots).toEqual([
      { column: 'k', direction: 'desc' },
      { column: 'fixed', direction: 'asc' },
      { column: 's', direction: 'asc' },
    ]);
  });
});
