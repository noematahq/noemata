import { describe, expect, test, vi } from 'vitest';
import { q } from '../query_node.ts';
import type {
  QueryExpressionNode,
  QueryLevelNode,
  QuerySelectNode,
  QueryWithEntryNode,
} from '../query_node.ts';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import { NodeContext } from '../node_context.ts';
import { mapSubqueryLevels } from './subquery_levels.ts';
import { structuralDialect } from './test_dialect.ts';

const star = [q.uncached.selectStar()];

/** `SELECT * FROM <table>`. */
function reads(table: string): QuerySelectNode {
  return q.uncached.select({ items: star, from: q.uncached.ident(table) });
}

/** The stand-in a test compiles a subquery to. */
const COMPILED = q.uncached.select({
  items: [q.uncached.selectItem(q.uncached.ident('compiled'))],
  context: {},
});

/**
 * Maps `level` over the view tables `t`, `u`, and `self`, and the view scalar
 * `scalar`, under the `WITH` names in `enclosing`. Nested levels can define
 * `t` and `u`, but not `self`.
 */
function mapped(
  level: QueryLevelNode,
  enclosing: ReadonlySet<string> = new Set(),
  templates: NodeContext = NodeContext.empty,
): { level: QueryLevelNode; compiled: QuerySelectNode[] } {
  const compiled: QuerySelectNode[] = [];
  const result = mapSubqueryLevels(
    level,
    {
      tableNames: new Set(['t', 'u', 'self']),
      dialect: structuralDialect,
      enclosing,
      definable: (table) => table !== 'self',
      defines: (name) => name === 't' || name === 'u' || name === 'self' || name === 'scalar',
      compile: (subquery) => {
        compiled.push(subquery);
        return COMPILED;
      },
    },
    templates,
  );
  return { level: result, compiled };
}

describe('mapSubqueryLevels', () => {
  test('maps a level read through a template invocation as the plain level', () => {
    const template = q.template(
      'statement',
      { source: 'select', filter: { optional: 'expression' } },
      ({ source, filter }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: tq.aliasedRelation(source, tq.unqualifiedIdentifier('a')),
          where: filter,
        }),
    );
    const source = q.uncached.select({ items: star, from: reads('t') });
    const filter = q.uncached.in(q.uncached.ident('x'), {
      subquery: q.uncached.select({ items: star, from: reads('u') }),
    });
    const invocation = template.bind({ source, filter });
    if (!QueryInvocationNode.is(invocation)) {
      throw new Error('Expected an invocation');
    }
    const read = mapped(
      invocation.prepared as QueryLevelNode,
      new Set(),
      NodeContext.empty.enter(invocation),
    );
    const plain = mapped(
      q.uncached.select({
        items: star,
        from: q.uncached.aliasedRelation(source, q.uncached.unqualifiedIdentifier('a')),
        where: filter,
      }),
    );
    expect({
      level: NodeContext.empty.enter(invocation).wrap(read.level).structuralKey,
      compiled: read.compiled.map((level) => level.structuralKey),
    }).toEqual({
      level: plain.level.structuralKey,
      compiled: plain.compiled.map((level) => level.structuralKey),
    });
  });

  test('compiles subqueries in sources, aliases, join sides, and nested subqueries', () => {
    const join = q.uncached.join({
      cross: {
        left: q.uncached.aliasedRelation(reads('t'), q.uncached.unqualifiedIdentifier('a')),
        right: q.uncached.select({ items: star, from: reads('u') }),
      },
    });
    const { level, compiled } = mapped(q.uncached.select({ items: star, from: join }));
    expect(compiled).toEqual([reads('t'), reads('u')]);
    expect(level).toEqual(
      q.uncached.select({
        items: star,
        from: q.uncached.join({
          cross: {
            left: q.uncached.aliasedRelation(COMPILED, q.uncached.unqualifiedIdentifier('a')),
            right: q.uncached.select({ items: star, from: COMPILED }),
          },
        }),
      }),
    );
  });

  test('skips the current level, compiled levels, other relations, and non-definable tables', () => {
    const nested = q.uncached.select({ items: star, from: q.uncached.ident('t'), context: {} });
    const level = q.uncached.select({
      items: star,
      from: q.uncached.join({ cross: { left: nested, right: reads('other') } }),
    });
    expect(mapped(level)).toEqual({ level, compiled: [] });
    expect(mapped(reads('t'))).toEqual({ level: reads('t'), compiled: [] });
    const self = q.uncached.select({ items: star, from: reads('self') });
    expect(mapped(self)).toEqual({ level: self, compiled: [] });
  });

  test('wraps a compiled arm of a set operation in a derived table', () => {
    const union = q.uncached.setOperation({
      left: reads('t'),
      operator: { union: {} },
      quantifier: { all: {} },
      right: reads('other'),
    });
    expect(mapped(union).level).toEqual(
      q.uncached.setOperation({
        left: q.uncached.select({ items: star, from: COMPILED }),
        operator: { union: {} },
        quantifier: { all: {} },
        right: reads('other'),
      }),
    );
  });

  test('compiles CTE bodies and skips subqueries that name an enclosing WITH entry', () => {
    const names = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('wanted'))],
      from: q.uncached.ident('t'),
    });
    const level = q.uncached.select({
      with: {
        entries: [
          q.uncached.cse(q.uncached.unqualifiedIdentifier('wanted'), q.uncached.number(1)),
          q.uncached.cte(q.uncached.unqualifiedIdentifier('per'), reads('u')),
        ],
      },
      items: star,
      from: names,
    });
    const { level: result, compiled } = mapped(level);
    expect(compiled).toEqual([reads('u')]);
    expect(result).toEqual(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cse(q.uncached.unqualifiedIdentifier('wanted'), q.uncached.number(1)),
            q.uncached.cte(q.uncached.unqualifiedIdentifier('per'), COMPILED),
          ],
        },
        items: star,
        from: names,
      }),
    );
  });

  test("compiles a CTE body whose subquery reads an earlier CTE without referencing the level's tables or scalars", () => {
    const per = q.uncached.select({
      items: star,
      from: q.uncached.ident('u'),
      where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('picks') }),
    });
    const level = q.uncached.select({
      with: {
        entries: [
          q.uncached.cte(q.uncached.unqualifiedIdentifier('ids'), reads('t')),
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('picks'),
            q.uncached.select({
              items: [q.uncached.selectItem(q.uncached.ident('x'))],
              from: q.uncached.ident('ids'),
            }),
          ),
          q.uncached.cte(q.uncached.unqualifiedIdentifier('per'), per),
        ],
      },
      items: star,
      from: q.uncached.ident('per'),
    });
    const { level: result, compiled } = mapped(level);
    // `picks` reads `ids`, whose body compiles to a level that binds `t` itself.
    expect(compiled).toEqual([reads('t'), per]);
    expect(result).toEqual(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(q.uncached.unqualifiedIdentifier('ids'), COMPILED),
            q.uncached.cte(
              q.uncached.unqualifiedIdentifier('picks'),
              q.uncached.select({
                items: [q.uncached.selectItem(q.uncached.ident('x'))],
                from: q.uncached.ident('ids'),
              }),
            ),
            q.uncached.cte(q.uncached.unqualifiedIdentifier('per'), COMPILED),
          ],
        },
        items: star,
        from: q.uncached.ident('per'),
      }),
    );
  });

  test('walks a CTE body once however many subqueries reach it', () => {
    /** The walks of the CTE body's level when `count` subqueries read the CTE. */
    const walks = (count: number) => {
      const picks = q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('x'))],
        from: q.uncached.ident('w'),
      });
      const spy = vi.spyOn(picks, 'someChild');
      const filters: QueryExpressionNode[] = Array.from({ length: count }, (_, index) =>
        q.uncached.in(q.uncached.ident(`a${index}`), {
          subquery: q.uncached.select({
            items: star,
            from: q.uncached.ident('t'),
            where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('picks') }),
          }),
        }),
      );
      const level = q.uncached.select({
        with: { entries: [q.uncached.cte(q.uncached.unqualifiedIdentifier('picks'), picks)] },
        items: star,
        from: q.uncached.ident('other'),
        where: filters.reduce((left, right) => q.uncached.binary(left, { and: {} }, right)),
      });
      const { compiled } = mapped(level);
      return { compiled: compiled.length, walks: spy.mock.calls.length };
    };
    expect({ one: walks(1), three: walks(3) }).toEqual({
      one: { compiled: 1, walks: 1 },
      three: { compiled: 3, walks: 1 },
    });
  });

  test('leaves a subquery when a CTE it reads names a table or scalar a level defines', () => {
    const per = q.uncached.select({
      items: star,
      from: q.uncached.ident('u'),
      where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('picks') }),
    });
    const viaTable = q.uncached.select({
      items: star,
      from: q.uncached.aliasedRelation(
        q.uncached.ident('t'),
        q.uncached.unqualifiedIdentifier('a'),
      ),
    });
    const viaScalar = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('scalar'))],
      from: q.uncached.ident('other'),
    });
    for (const body of [viaTable, viaScalar]) {
      const level = q.uncached.select({
        with: {
          entries: [
            q.uncached.cte(q.uncached.unqualifiedIdentifier('raw'), body),
            q.uncached.cte(q.uncached.unqualifiedIdentifier('picks'), reads('raw')),
            q.uncached.cte(q.uncached.unqualifiedIdentifier('per'), per),
          ],
        },
        items: star,
        from: q.uncached.ident('per'),
      });
      expect(mapped(level).compiled).toEqual([]);
    }
  });

  test('reads a CTE that a WITH scalar of a level inside it hides as no CTE', () => {
    const inner = q.uncached.select({
      items: star,
      from: q.uncached.ident('t'),
      where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('picks') }),
    });
    const level = (scalars: QueryWithEntryNode[]) =>
      q.uncached.select({
        with: { entries: [q.uncached.cte(q.uncached.unqualifiedIdentifier('picks'), reads('w'))] },
        items: star,
        from: q.uncached.aliasedRelation(
          q.uncached.select({
            ...(scalars.length > 0 ? { with: { entries: scalars } } : {}),
            items: star,
            from: q.uncached.aliasedRelation(inner, q.uncached.unqualifiedIdentifier('i')),
          }),
          q.uncached.unqualifiedIdentifier('o'),
        ),
      });
    const scalar = q.uncached.cse(q.uncached.unqualifiedIdentifier('picks'), q.uncached.number(1));
    expect({
      visible: mapped(level([])).compiled,
      hidden: mapped(level([scalar])).compiled,
    }).toEqual({ visible: [inner], hidden: [] });
  });

  test('leaves a subquery that names a WITH entry around the level', () => {
    const per = q.uncached.select({
      items: star,
      from: q.uncached.ident('u'),
      where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('picks') }),
    });
    const level = q.uncached.select({ items: star, from: per });
    expect(mapped(level, new Set(['picks'])).compiled).toEqual([]);
    expect(mapped(level).compiled).toEqual([per]);
  });

  test('compiles subqueries in expression position: IN, a scalar subquery, a join condition, a WITH scalar', () => {
    const level = q.uncached.select({
      with: {
        entries: [
          q.uncached.cse(
            q.uncached.unqualifiedIdentifier('top'),
            q.uncached.scalarSubquery(reads('u')),
          ),
        ],
      },
      items: [q.uncached.selectItem(q.uncached.scalarSubquery(reads('t')))],
      from: q.uncached.join({
        inner: {
          left: q.uncached.ident('a'),
          right: q.uncached.ident('b'),
          condition: { on: q.uncached.in(q.uncached.ident('x'), { subquery: reads('t') }) },
        },
      }),
      where: q.uncached.in(q.uncached.ident('x'), { subquery: reads('u') }),
    });
    const { level: result, compiled } = mapped(level);
    expect(compiled).toEqual([reads('u'), reads('t'), reads('t'), reads('u')]);
    expect(result).toEqual(
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cse(
              q.uncached.unqualifiedIdentifier('top'),
              q.uncached.scalarSubquery(COMPILED),
            ),
          ],
        },
        items: [q.uncached.selectItem(q.uncached.scalarSubquery(COMPILED))],
        from: q.uncached.join({
          inner: {
            left: q.uncached.ident('a'),
            right: q.uncached.ident('b'),
            condition: { on: q.uncached.in(q.uncached.ident('x'), { subquery: COMPILED }) },
          },
        }),
        where: q.uncached.in(q.uncached.ident('x'), { subquery: COMPILED }),
      }),
    );
  });

  test('leaves a subquery that qualifies a name with a relation of an enclosing FROM', () => {
    const correlated = q.uncached.select({
      items: star,
      from: q.uncached.ident('t'),
      where: q.uncached.binary(
        q.uncached.ident(['t', 'x']),
        { equal: {} },
        q.uncached.ident(['o', 'x']),
      ),
    });
    const own = q.uncached.select({
      items: star,
      from: q.uncached.ident('t'),
      where: q.uncached.binary(q.uncached.ident(['t', 'x']), { equal: {} }, q.uncached.number(1)),
    });
    const level = (subquery: QuerySelectNode) =>
      q.uncached.select({
        items: star,
        from: q.uncached.aliasedRelation(
          q.uncached.ident('t'),
          q.uncached.unqualifiedIdentifier('o'),
        ),
        where: q.uncached.in(q.uncached.ident('x'), { subquery }),
      });
    expect(mapped(level(correlated)).compiled).toEqual([]);
    // The subquery's reference to its own table does not correlate with the outer query.
    expect(
      mapped(
        q.uncached.select({
          items: star,
          from: q.uncached.ident('t'),
          where: q.uncached.in(q.uncached.ident('x'), { subquery: own }),
        }),
      ).compiled,
    ).toEqual([own]);
  });

  test('qualifies an enclosing table by the path the dialect matches', () => {
    const subquery = (qualifier: string[]) =>
      q.uncached.select({
        items: star,
        from: q.uncached.ident('t'),
        where: q.uncached.binary(
          q.uncached.ident([...qualifier, 'x']),
          { equal: {} },
          q.uncached.number(1),
        ),
      });
    const level = (inner: QuerySelectNode) =>
      q.uncached.select({
        items: star,
        from: q.uncached.ident(['db', 'o']),
        where: q.uncached.in(q.uncached.ident('x'), { subquery: inner }),
      });
    // Standard scoping names a table by its whole path only.
    expect({
      path: mapped(level(subquery(['db', 'o']))).compiled.length,
      lastPart: mapped(level(subquery(['o']))).compiled.length,
    }).toEqual({ path: 0, lastPart: 1 });
  });
});
