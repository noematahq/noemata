import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads, nameTemplate } from '../testing/bound_root_reads.ts';
import { bareColumnName } from './bare_column_name.ts';

describe('bareColumnName', () => {
  it('reads a column name in a slot value as in the plain tree', () => {
    const cases = {
      name: nameTemplate.bind({ name: q.uncached.ident('Latency') }),
      nested: nameTemplate.bind({
        name: nameTemplate.bind({ name: q.uncached.syntax.expression('Rows') }),
      }),
      computed: nameTemplate.bind({ name: q.uncached.call('lower', [q.uncached.ident('a')]) }),
    };
    const { result, rootReads } = countBoundRootReads(() =>
      Object.fromEntries(Object.entries(cases).map(([key, node]) => [key, bareColumnName(node)])),
    );
    expect({ result, rootReads }).toEqual({
      result: Object.fromEntries(
        Object.entries(cases).map(([key, node]) => [key, bareColumnName(expandInvocations(node))]),
      ),
      rootReads: 0,
    });
    expect(result).toEqual({ name: 'Latency', nested: 'Rows', computed: undefined });
  });
});
