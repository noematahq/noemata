import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads, nameTemplate, selectTemplate } from '../testing/bound_root_reads.ts';
import { resultColumnSources } from './result_column_sources.ts';

const aliased = (expression: Parameters<typeof q.uncached.selectItem>[0], alias: string) =>
  q.uncached.aliasedSelectItem(
    q.uncached.selectItem(expression),
    q.uncached.unqualifiedIdentifier(alias),
  );

const level = q.uncached.select({
  items: [
    aliased(q.uncached.ident('DurationP95'), 'Latency'),
    q.uncached.selectItem(q.uncached.ident('Rows')),
    aliased(q.uncached.ident('Rows'), 'Rows'),
    aliased(q.uncached.syntax.expression('Errors'), 'Failures'),
    aliased(q.uncached.call('lower', [q.uncached.ident('ServiceName')]), 'Service'),
  ],
  from: q.uncached.ident('spans'),
});

describe('resultColumnSources', () => {
  test('maps renamed bare columns through subqueries and star wraps', () => {
    const outer = q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.ident('Latency')),
        aliased(q.uncached.ident('Rows'), 'Count'),
      ],
      from: level,
    });
    const wrapped = q.uncached.select({ items: [q.uncached.selectStar()], from: level });
    expect({
      level: Object.fromEntries(resultColumnSources(level)),
      outer: Object.fromEntries(resultColumnSources(outer)),
      wrapped: Object.fromEntries(resultColumnSources(wrapped)),
    }).toEqual({
      level: { Latency: 'DurationP95', Failures: 'Errors' },
      outer: { Latency: 'DurationP95', Count: 'Rows' },
      wrapped: { Latency: 'DurationP95', Failures: 'Errors' },
    });
  });

  test('stops at a column that a subquery computes', () => {
    const computed = q.uncached.select({
      items: [
        aliased(q.uncached.syntax.expression('DurationP95 / 1000'), 'DurationP95'),
        aliased(q.uncached.ident('Rows'), 'Count'),
      ],
      from: q.uncached.ident('spans'),
    });
    const outer = (from: typeof level) =>
      q.uncached.select({
        items: [
          aliased(q.uncached.ident('DurationP95'), 'Seconds'),
          aliased(q.uncached.ident('Count'), 'Total'),
        ],
        from,
      });
    const wrapped = q.uncached.select({ items: [q.uncached.selectStar()], from: computed });
    const service = q.uncached.select({
      items: [aliased(q.uncached.ident('Service'), 'Name')],
      from: level,
    });
    expect({
      computed: Object.fromEntries(resultColumnSources(outer(computed))),
      wrapped: Object.fromEntries(resultColumnSources(outer(wrapped))),
      service: Object.fromEntries(resultColumnSources(service)),
    }).toEqual({ computed: { Total: 'Rows' }, wrapped: { Total: 'Rows' }, service: {} });
  });
});

describe('resultColumnSources through template invocations', () => {
  const ident = (name: string) => q.uncached.ident(name);
  const outerTemplate = q.template(
    'statement',
    { columns: { list: 'select_item' }, where: { optional: 'expression' }, source: 'relation' },
    ({ columns, where, source }, tq) =>
      tq.select({ items: [tq.selectItem(tq.ident('Latency')), columns], from: source, where }),
  );

  test('maps renamed columns through list, optional, and nested slots as the plain tree does', () => {
    const invocation = outerTemplate.bind({
      columns: [
        aliased(ident('Rows'), 'Count'),
        q.uncached.selectItem(nameTemplate.bind({ name: ident('Failures') })),
      ],
      where: undefined,
      source: selectTemplate.bind({
        columns: [aliased(ident('DurationP95'), 'Latency'), aliased(ident('Errors'), 'Failures')],
        where: q.uncached.binary(ident('a'), { equal: {} }, ident('b')),
        value: ident('Rows'),
      }),
    });
    const { result, rootReads } = countBoundRootReads(() =>
      Object.fromEntries(resultColumnSources(invocation)),
    );
    expect({ result, rootReads }).toEqual({
      result: Object.fromEntries(resultColumnSources(expandInvocations(invocation))),
      rootReads: 0,
    });
    expect(result).toEqual({ Latency: 'DurationP95', Failures: 'Errors', Count: 'Rows' });
  });
});
