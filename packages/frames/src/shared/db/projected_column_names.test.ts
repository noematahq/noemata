import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads, nameTemplate } from '../testing/bound_root_reads.ts';
import { projectedColumnNames } from './projected_column_names.ts';

describe('projectedColumnNames through template invocations', () => {
  const ident = (name: string) => q.uncached.ident(name);
  const projection = q.template(
    'statement',
    { columns: { list: 'select_item' }, where: { optional: 'expression' }, source: 'relation' },
    ({ columns, where, source }, tq) =>
      tq.select({ items: [tq.selectItem(tq.ident('a')), columns], from: source, where }),
  );
  const table = q.template('statement', { name: 'identifier' }, ({ name }, tq) =>
    tq.select({ items: [tq.selectStar()], from: name }),
  );

  it('projects the columns of list, optional, and nested slots as the plain tree does', () => {
    const cases = {
      projected: projection.bind({
        columns: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(ident('b')),
            q.uncached.unqualifiedIdentifier('renamed'),
          ),
          q.uncached.selectItem(nameTemplate.bind({ name: ident('c') })),
        ],
        where: undefined,
        source: table.bind({ name: ident('otel') }),
      }),
      filtered: projection.bind({
        columns: [],
        where: q.uncached.binary(ident('a'), { equal: {} }, ident('b')),
        source: ident('otel'),
      }),
    };
    const columns = new Set(['a', 'b', 'c']);
    const project = (relation: (typeof cases)[keyof typeof cases]) => {
      const projected = projectedColumnNames(relation, 'otel', clickhouseDialect);
      return projected === undefined ? 'unsupported' : [...(projected(columns) ?? [])];
    };
    const { result, rootReads } = countBoundRootReads(() =>
      Object.fromEntries(Object.entries(cases).map(([name, node]) => [name, project(node)])),
    );
    expect({ result, rootReads }).toEqual({
      result: Object.fromEntries(
        Object.entries(cases).map(([name, node]) => [name, project(expandInvocations(node))]),
      ),
      rootReads: 0,
    });
    expect(result).toEqual({ projected: ['a', 'renamed', 'c'], filtered: 'unsupported' });
  });
});
