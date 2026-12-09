import { describe, expect, it } from 'vitest';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { StatementASTOptions } from '@noemata/sql/composed_statement.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { composeStatementAST } from './compose_statement.ts';
import { clickhouseDialect } from './dialect.ts';

const u = q.uncached;

/** The options of an executed statement in `region` with the values `parameters` for its free names. */
function options(
  region: ASTRegion,
  parameters: Record<string, unknown> | undefined,
): StatementASTOptions {
  return { region, levels: false, parameters, interning: q.process };
}

/** The holes, the values and the printed text of the executed statement of `node`. */
function executed(node: QueryNode, parameters?: Record<string, unknown>) {
  using region = ASTRegion.create(false);
  using composed = clickhouseDialect.ast(node, options(region, parameters));
  const text = clickhouseDialect.print(composed);
  return {
    hash: composed.statement.root.hash,
    holes: composed.holes,
    values: composed.statement.parameters,
    sql: text.sql,
    positions: text.positions,
  };
}

describe('the executed composition of a statement', () => {
  const filtered = u.select({
    items: [u.selectItem(u.ident('name')), u.selectItem(u.param('x', 3, 'int64'))],
    from: u.ident('t'),
    where: u.binary(
      u.binary(u.ident('zone'), { equal: {} }, u.placeholder('zone', 'string')),
      { and: {} },
      u.binary(
        u.syntax.expression('id > {least:UInt32}'),
        { and: {} },
        u.binary(u.ident('region'), { equal: {} }, u.placeholder('zone', 'string')),
      ),
    ),
  });

  it('binds each free name once to a hole at the root, after the values of the tree', () => {
    expect(executed(filtered, { zone: 'eu', unused: 1 })).toEqual({
      hash: expect.any(String),
      holes: [
        { constant: { type: 'Int64' } },
        { lookup: { name: 'zone', type: 'String' } },
        { lookup: { name: 'least', type: 'UInt32' } },
      ],
      // A compiled value fills the hole of its name; a name the values do not hold stays empty.
      values: [3, 'eu', undefined],
      sql: 'SELECT name, {qp0:Int64} FROM t WHERE zone = {qp1:String} AND (id > {qp2:UInt32} AND region = {qp1:String})',
      positions: { qp0: 0, qp1: 1, qp2: 2 },
    });
  });

  it('composes one structure and one hole list on every composition, whatever the values', () => {
    const first = executed(filtered, { zone: 'eu' });
    const second = executed(filtered, { zone: 'us', least: 5 });
    expect({
      hash: first.hash === second.hash,
      holes: first.holes,
      sameHoles: second.holes,
      values: [first.values, second.values],
    }).toEqual({
      hash: true,
      holes: first.holes,
      sameHoles: first.holes,
      values: [
        [3, 'eu', undefined],
        [3, 'us', 5],
      ],
    });
  });

  it('gives a free name with the shape of a position name a hole as any other name', () => {
    const statement = u.select({
      items: [u.selectItem(u.param('x', 1, 'int64')), u.selectItem(u.placeholder('qp0', 'string'))],
      where: u.syntax.expression('a = {qp1:String}'),
    });
    expect(executed(statement, { qp0: 'a' })).toEqual({
      hash: expect.any(String),
      holes: [
        { constant: { type: 'Int64' } },
        { lookup: { name: 'qp0', type: 'String' } },
        { lookup: { name: 'qp1', type: 'String' } },
      ],
      values: [1, 'a', undefined],
      sql: 'SELECT {qp0:Int64}, {qp1:String} WHERE a = {qp2:String}',
      positions: { qp0: 0, qp1: 1, qp2: 2 },
    });
  });

  it('keeps the names of text that the lexer cannot read, as text holes with the values of those names', () => {
    const statement = u.select({
      items: [u.selectItem(u.syntax.expression({ sql: "f('{x:Int64}' {", parameters: { x: 2 } }))],
      from: u.ident('t'),
    });
    const composed = executed(statement, { window: 7 });
    expect({
      holes: composed.holes,
      values: composed.values,
      positions: composed.positions,
    }).toEqual({
      holes: [{ text: { name: 'x' } }, { text: { name: 'window' } }],
      values: [2, 7],
      positions: { x: 0, window: 1 },
    });
  });

  it('gives a name of unreadable text one text hole when a compiled value has the same name and value', () => {
    const statement = u.select({
      items: [u.selectItem(u.syntax.expression({ sql: "f('{a:Int64}' {", parameters: { a: 1 } }))],
      from: u.ident('t'),
    });
    const composed = executed(statement, { a: 1, b: 2 });
    expect({
      holes: composed.holes,
      values: composed.values,
      positions: composed.positions,
    }).toEqual({
      holes: [{ text: { name: 'a' } }, { text: { name: 'b' } }],
      values: [1, 2],
      positions: { a: 0, b: 1 },
    });
  });

  it('binds a free name that unreadable text reads by name to the lookup hole of the name', () => {
    const statement = u.select({
      items: [
        u.selectItem(u.placeholder('x', 'int64')),
        u.selectItem(u.syntax.expression("f('{x:Int64}' {")),
      ],
      from: u.ident('t'),
    });
    const composed = executed(statement, { x: 5 });
    expect({
      holes: composed.holes,
      values: composed.values,
      positions: composed.positions,
    }).toEqual({
      holes: [{ lookup: { name: 'x', type: 'Int64' } }],
      values: [5],
      positions: { qp0: 0, x: 0 },
    });
  });

  it('gives a bound Identifier placeholder a constant hole and a free one a lookup hole', () => {
    const bound = u.select({
      items: [u.selectStar()],
      from: u.syntax.relation({ sql: '{db:Identifier}.events', parameters: { db: 'logs' } }),
    });
    const free = u.select({
      items: [u.selectStar()],
      from: u.syntax.relation('{db:Identifier}.events'),
    });
    const composed = executed(free, { db: 'logs' });
    const held = executed(bound);
    expect({
      // The text facts inline the value for analysis; the statement holds it at a position.
      bound: { holes: held.holes, values: held.values, sql: held.sql },
      // A database request substitutes the value by the type of the placeholder (`bindStatement`).
      free: { holes: composed.holes, values: composed.values, sql: composed.sql },
    }).toEqual({
      bound: {
        holes: [{ constant: { type: 'Identifier' } }],
        values: ['logs'],
        sql: 'SELECT * FROM {qp0:Identifier}.events',
      },
      free: {
        holes: [{ lookup: { name: 'db', type: 'Identifier' } }],
        values: ['logs'],
        sql: 'SELECT * FROM {qp0:Identifier}.events',
      },
    });
  });

  it('keeps the names of free placeholders when it composes text that is parsed again', () => {
    using region = ASTRegion.create(false);
    using composed = composeStatementAST(filtered, options(region, { zone: 'eu' }), 'named');
    expect({
      holes: composed.holes,
      sql: clickhouseDialect.render(filtered, { parameters: { zone: 'eu' } }).sql,
    }).toEqual({
      holes: [{ constant: { type: 'Int64' } }],
      sql: 'SELECT name, {qp0:Int64} FROM t WHERE zone = {zone:String} AND (id > {least:UInt32} AND region = {zone:String})',
    });
  });
});
