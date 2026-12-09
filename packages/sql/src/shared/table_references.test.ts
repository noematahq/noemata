import { expect, test } from 'vitest';
import { structuralDialect } from './compile/test_dialect.ts';
import { q } from './query_node.ts';
import { referencedTables } from './table_references.ts';

const star = q.uncached.selectStar();

/** `SELECT * FROM <relation>`. */
function starFrom(relation: Parameters<typeof q.uncached.select>[0]['from']) {
  return q.uncached.select({ items: [star], from: relation });
}

/** `WITH events AS (SELECT * FROM t) SELECT * FROM <relation>`. */
function withEvents(relation: Parameters<typeof q.uncached.select>[0]['from']) {
  return q.uncached.select({
    with: {
      entries: [
        q.uncached.cte(q.uncached.unqualifiedIdentifier('events'), starFrom(q.uncached.ident('t'))),
      ],
    },
    items: [star],
    from: relation,
  });
}

const tables = (node: Parameters<typeof referencedTables>[0]) =>
  [...referencedTables(node, structuralDialect.context)].sort();

test('a CTE name hides a table only in the select that declares the CTE', () => {
  const union = q.uncached.setOperation({
    left: withEvents(q.uncached.ident('events')),
    operator: { union: {} },
    quantifier: { all: {} },
    right: starFrom(q.uncached.ident('events')),
  });

  expect({
    declared: tables(withEvents(q.uncached.ident('events'))),
    nested: tables(withEvents(starFrom(q.uncached.ident('events')))),
    sibling: tables(union),
  }).toEqual({
    declared: ['t'],
    nested: ['t'],
    sibling: ['events', 't'],
  });
});

test('a relation bound into a template slot reads the CTEs in scope at the slot', () => {
  const template = q.template('relation', { source: 'relation' }, ({ source }, tq) =>
    tq.select({
      with: {
        entries: [
          tq.cte(
            tq.unqualifiedIdentifier('events'),
            tq.select({ items: [tq.selectStar()], from: tq.ident('t') }),
          ),
        ],
      },
      items: [tq.selectStar()],
      from: source,
    }),
  );
  const instance = template.prepare();

  expect({
    cte: tables(instance.bind({ source: q.uncached.ident('events') })),
    table: tables(instance.bind({ source: q.uncached.ident('other') })),
  }).toEqual({ cte: ['t'], table: ['other', 't'] });
});

test('a slot used inside and outside a CTE scope reads the table outside it', () => {
  const template = q.template('relation', { source: 'relation' }, ({ source }, tq) =>
    tq.setOperation({
      left: tq.select({
        with: {
          entries: [
            tq.cte(
              tq.unqualifiedIdentifier('events'),
              tq.select({ items: [tq.selectStar()], from: tq.ident('t') }),
            ),
          ],
        },
        items: [tq.selectStar()],
        from: source,
      }),
      operator: { union: {} },
      quantifier: { all: {} },
      right: tq.select({ items: [tq.selectStar()], from: source }),
    }),
  );

  expect(tables(template.prepare().bind({ source: q.uncached.ident('events') }))).toEqual([
    'events',
    't',
  ]);
});

test('a CTE bound into a slot hides a table only in the select whose WITH holds the slot', () => {
  const template = q.template('relation', { events: 'cte' }, ({ events }, tq) =>
    tq.setOperation({
      left: tq.select({
        with: { entries: [events] },
        items: [tq.selectStar()],
        from: tq.ident('events'),
      }),
      operator: { union: {} },
      quantifier: { all: {} },
      right: tq.select({ items: [tq.selectStar()], from: tq.ident('events') }),
    }),
  );
  const events = q.uncached.cte(
    q.uncached.unqualifiedIdentifier('events'),
    starFrom(q.uncached.ident('t')),
  );

  expect(tables(template.prepare().bind({ events }))).toEqual(['events', 't']);
});

test('a CTE bound into a slot hides the table its select reads', () => {
  const template = q.template('relation', { events: 'cte' }, ({ events }, tq) =>
    tq.select({ with: { entries: [events] }, items: [tq.selectStar()], from: tq.ident('events') }),
  );
  const events = q.uncached.cte(
    q.uncached.unqualifiedIdentifier('events'),
    starFrom(q.uncached.ident('t')),
  );

  expect(tables(template.prepare().bind({ events }))).toEqual(['t']);
});
