import { describe, expect, it } from 'vitest';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { renderCompiledQuery, type CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

describe('compiled queries through the ClickHouse dialect', () => {
  const template = q.template(
    'select',
    { bound: 'number', label: 'string', flag: 'bool' },
    ({ bound, label, flag }, tq) =>
      tq.select({
        items: [
          tq.selectStar(),
          tq.aliasedSelectItem(tq.selectItem(label), q.uncached.unqualifiedIdentifier('label')),
        ],
        from: tq.ident('evaluation'),
        where: tq.binary(
          tq.binary(tq.ident('value'), { greater_than: {} }, bound),
          { and: {} },
          tq.binary(tq.ident('held'), { equal: {} }, flag),
        ),
      }),
  );
  const compiled = (bound: string, label: string, flag: boolean): CompiledQuery => ({
    node: template.bind({
      bound: q.uncached.number(bound),
      label: q.uncached.string(label),
      flag: q.uncached.bool(flag),
    }),
    parameters: { other: 1 },
    interning: q.process,
  });

  it('composes one structure and prints one text for invocations that differ in their literals, with each literal at a position', () => {
    using region = ASTRegion.create(false);
    const composed = (bound: string, label: string, flag: boolean) => {
      const { node, parameters, interning } = compiled(bound, label, flag);
      using statement = clickhouseDialect.ast(node, {
        region,
        levels: false,
        parameters,
        interning,
      });
      return {
        hash: statement.statement.root.hash,
        values: statement.statement.parameters,
        holes: statement.holes,
        sql: clickhouseDialect.print(statement).sql,
      };
    };
    const [first, second] = [composed('5', 'a', false), composed('1789511400000', "it's", true)];
    expect({
      sameHash: first.hash === second.hash,
      first: { ...first, hash: undefined },
      second: { ...second, hash: undefined },
    }).toEqual({
      sameHash: true,
      first: {
        hash: undefined,
        // The statement composes over the template's body, so the values take their positions in slot order.
        values: ['5', 'a', false],
        holes: [
          { constant: { type: 'Float64' } },
          { constant: { type: 'String' } },
          { constant: { type: 'Bool' } },
        ],
        // Each literal prints as the placeholder of its position, so both print one text.
        sql: 'SELECT *, {qp1:String} AS label FROM evaluation WHERE value > {qp0:Float64} AND held = {qp2:Bool}',
      },
      second: {
        hash: undefined,
        values: ['1789511400000', "it's", true],
        holes: [
          { constant: { type: 'Float64' } },
          { constant: { type: 'String' } },
          { constant: { type: 'Bool' } },
        ],
        sql: 'SELECT *, {qp1:String} AS label FROM evaluation WHERE value > {qp0:Float64} AND held = {qp2:Bool}',
      },
    });
  });

  it('renders an invocation in place, with its literals in the text', () => {
    expect({
      positive: renderCompiledQuery(compiled('5', 'a', false), clickhouseDialect).sql,
      negative: renderCompiledQuery(compiled('-5', 'a', false), clickhouseDialect).sql,
    }).toEqual({
      positive: "SELECT *, 'a' AS label FROM evaluation WHERE value > 5 AND held = false",
      negative: "SELECT *, 'a' AS label FROM evaluation WHERE value > -5 AND held = false",
    });
  });

  it('renders an invocation with a slot value that is not a literal in place', () => {
    const source = q.template(
      'select',
      { from: 'relation', bound: 'number' },
      ({ from, bound }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from,
          where: tq.binary(tq.ident('value'), { greater_than: {} }, bound),
        }),
    );
    expect(
      renderCompiledQuery(
        {
          node: source.bind({ from: q.uncached.ident('spans'), bound: q.uncached.number('5') }),
          parameters: {},
          interning: q.process,
        },
        clickhouseDialect,
      ),
    ).toEqual({ sql: 'SELECT * FROM spans WHERE value > 5', placeholders: [] });
  });
});
