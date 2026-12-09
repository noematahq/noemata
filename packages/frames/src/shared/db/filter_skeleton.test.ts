import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads } from '../testing/bound_root_reads.ts';
import { FilterSkeleton } from './filter_skeleton.ts';

describe('FilterSkeleton through template invocations', () => {
  const equals = q.template('expression', { value: 'expression' }, ({ value }, tq) =>
    tq.binary(tq.ident('c'), { equal: {} }, value),
  );
  const filter = q.template(
    'expression',
    { values: { list: 'expression' }, nested: 'expression' },
    ({ values, nested }, tq) =>
      tq.binary(
        tq.in(tq.ident('a'), { values: { expressions: [tq.string('x'), values] } }),
        { and: {} },
        nested,
      ),
  );

  it('replaces values in list slots and nested invocations as in the plain tree', () => {
    const predicate = filter.bind({
      values: [q.uncached.string('y')],
      nested: equals.bind({ value: q.uncached.string('z') }),
    });
    const skeleton = (node: typeof predicate) => {
      const read = new FilterSkeleton(node, clickhouseDialect);
      return { sql: read.text(0), values: read.values(0) };
    };
    const plain = skeleton(expandInvocations(predicate));
    expect(plain.values).toEqual({ _filter_0_0: 'x', _filter_0_1: 'y', _filter_0_2: 'z' });
    expect(countBoundRootReads(() => skeleton(predicate))).toEqual({ result: plain, rootReads: 0 });
  });
});
