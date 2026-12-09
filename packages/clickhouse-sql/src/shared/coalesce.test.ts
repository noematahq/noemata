import { expect, it } from 'vitest';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { view } from '@noemata/sql/native_form.ts';
import { clickhouseDialect } from './dialect.ts';

it.each(['coalesce', 'COALESCE', 'CoAlEsCe'])(
  'reduces %s to a structural node and prints it as coalesce',
  (name) => {
    const node = clickhouseDialect.parseExpressionOrThrow(q.uncached, `${name}(a, b)`);
    expect(view(node)).toEqual(q.uncached.coalesce([q.uncached.ident('a'), q.uncached.ident('b')]));
    expect(clickhouseDialect.render(node).sql).toBe('coalesce(a, b)');
    expect(view(node).children()).toEqual([q.uncached.ident('a'), q.uncached.ident('b')]);
  },
);
it('prints an authored structural COALESCE', () => {
  expect(
    clickhouseDialect.render(q.uncached.coalesce([q.uncached.ident('a'), q.uncached.number(0)]))
      .sql,
  ).toBe('coalesce(a, 0)');
});

it.each(['plus', 'isNotDistinctFrom', 'coalesce'])(
  'lowers authored %s calls as well as parsed text',
  (name) => {
    const schema = {
      columns: new Set(['a']),
      scalar_types: new Map([
        ['a', { value: { integer: { bits: 32 as const, signed: true } }, nullable: true }],
      ]),
      unorderable: new Set<string>(),
    };
    const node = q.uncached.select({
      from: q.uncached.ident('t'),
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(
            q.uncached.call(name, [q.uncached.ident('a'), q.uncached.number(1)]),
          ),
          q.uncached.unqualifiedIdentifier('value'),
        ),
      ],
    });
    expect(
      planInMemoryQuery(node, new Map([['t', schema]]), {}, clickhouseDialect).plan,
    ).toHaveProperty('in_memory');
  },
);
