import { describe, expect, it } from 'vitest';
import { facts } from './facts.ts';
import { parse } from './parser.ts';

describe('facts', () => {
  it('separates what a statement reads from what it binds', () => {
    expect(
      facts(
        parse(
          'WITH c AS (SELECT 1), 2 AS two SELECT t.a, b, count(*), sum(x) AS s, arrayMap(x -> x + y, arr), {p:String}, {q:UInt64} FROM db.t AS t JOIN c ON t.id = c.id LEFT JOIN numbers(3) AS n ON 1 WHERE d.e > {p:String} AND (SELECT max(z) FROM other) > 0',
        ),
      ),
    ).toEqual({
      tables: [{ name: 't', database: 'db' }, { name: 'other' }],
      tableFunctions: ['numbers'],
      columns: [
        { name: 'a', qualifier: 't' },
        { name: 'b' },
        { name: 'x' },
        { name: 'y' },
        { name: 'arr' },
        { name: 'id', qualifier: 't' },
        { name: 'id', qualifier: 'c' },
        { name: 'e', qualifier: 'd' },
        { name: 'z' },
      ],
      functions: ['count', 'sum', 'arrayMap', 'plus', 'equals', 'and', 'greater', 'max'],
      parameters: [
        { name: 'p', type: 'String' },
        { name: 'q', type: 'UInt64' },
      ],
      cteNames: ['c', 'two'],
      relationAliases: ['t', 'n'],
      selectsDynamicColumns: true,
    });
  });

  it('keeps a database-qualified table that shares a CTE name', () => {
    expect(facts(parse('WITH spans AS (SELECT 1) SELECT * FROM default.spans')).tables).toEqual([
      { name: 'spans', database: 'default' },
    ]);
    expect(facts(parse('WITH spans AS (SELECT 1) SELECT a FROM spans')).tables).toEqual([]);
    expect(facts(parse('SELECT a FROM t')).selectsDynamicColumns).toBe(false);
  });
});
