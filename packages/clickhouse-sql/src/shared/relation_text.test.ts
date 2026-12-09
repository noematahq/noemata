import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

/** The SQL of `SELECT *` from the relation of `text`. */
function selectFrom(text: string): string {
  return clickhouseDialect.render(
    q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.syntax.relation(text),
      group_by: [q.uncached.ident('a')],
    }),
  ).sql;
}

describe('relation text', () => {
  test('renders the table, qualified table, or table function its text spells', () => {
    expect({
      table: selectFrom('events'),
      qualified: selectFrom('db.events'),
      call: selectFrom('numbers(3)'),
    }).toEqual({
      table: 'SELECT * FROM events GROUP BY a',
      qualified: 'SELECT * FROM db.events GROUP BY a',
      call: 'SELECT * FROM numbers(3) GROUP BY a',
    });
  });

  test('reads no alias or join, and renders text with either as written', () => {
    const texts = ['numbers(10) AS n', 't x', 'a JOIN b USING (k)', 't ARRAY JOIN arr'];
    expect(
      Object.fromEntries(
        texts.map((text) => [
          text,
          {
            kind: q.uncached.syntax.relation(text).parseRelation(clickhouseDialect.context).kind,
            sql: selectFrom(text),
          },
        ]),
      ),
    ).toEqual({
      'numbers(10) AS n': { kind: 'syntax', sql: 'SELECT * FROM numbers(10) AS n GROUP BY a' },
      't x': { kind: 'syntax', sql: 'SELECT * FROM t x GROUP BY a' },
      'a JOIN b USING (k)': { kind: 'syntax', sql: 'SELECT * FROM a JOIN b USING (k) GROUP BY a' },
      't ARRAY JOIN arr': { kind: 'syntax', sql: 'SELECT * FROM t ARRAY JOIN arr GROUP BY a' },
    });
  });

  test('selects from text with an alias that structure aliases again', () => {
    expect(
      clickhouseDialect.render(
        q.uncached.select({
          items: [q.uncached.selectStar()],
          from: q.uncached.aliasedRelation(
            q.uncached.syntax.relation('numbers(10) AS n'),
            q.uncached.unqualifiedIdentifier('m'),
          ),
        }),
      ).sql,
    ).toBe('SELECT * FROM (SELECT * FROM numbers(10) AS n) AS m');
  });
});
