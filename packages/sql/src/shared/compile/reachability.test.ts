import { describe, expect, test } from 'vitest';
import { NodeRead } from '../node_read.ts';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import type { QueryExpressionNode, QueryNode } from '../query_node.ts';
import { entryReferences, findReachableExpressions, Reachability } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';

/** A `WITH` entry by its name, with a body read in an invocation or as a plain node. */
interface CommonExpressionEntry {
  name: string;
  body: QueryNode | NodeRead;
}

const references = (node: QueryNode | NodeRead) => entryReferences(node, structuralDialect);

const kept = (root: QueryNode | NodeRead, entries: CommonExpressionEntry[]): string[] =>
  [
    ...findReachableExpressions(
      references(root),
      entries.map(({ name, body }) => ({ name, references: references(body) })),
    ),
  ].sort();

const select = (...items: QueryExpressionNode[]): QueryNode =>
  q.uncached.select({
    items: items.map((item) => q.uncached.selectItem(item)),
    from: q.uncached.ident('t'),
  });

describe('findReachableExpressions', () => {
  const entries: CommonExpressionEntry[] = [
    { name: 'a', body: q.uncached.ident('b') },
    { name: 'b', body: q.uncached.number(1) },
    { name: 'c', body: q.uncached.ident('a') },
    { name: 't', body: q.uncached.null() },
  ];

  test('reaches an identifier and, transitively, the entries its body names', () => {
    expect(kept(select(q.uncached.ident('a')), entries)).toEqual(['a', 'b', 't']);
  });

  test('treats a literal and a param as values, never references', () => {
    expect(
      kept(select(q.uncached.number(1), q.uncached.param('p', 'a', 'string')), entries),
    ).toEqual(['t']);
  });

  test('matches a qualified FROM table by its full name and a qualified column by its leaf', () => {
    const qualified: CommonExpressionEntry[] = [
      { name: 'db.t', body: q.uncached.null() },
      { name: 'db', body: q.uncached.null() },
      { name: 't', body: q.uncached.null() },
      { name: 'col', body: q.uncached.null() },
      { name: 'u', body: q.uncached.null() },
    ];
    const joined = q.uncached.join({
      left: {
        left: q.uncached.ident(['db', 't']),
        right: q.uncached.ident('u'),
        condition: { on: q.uncached.ident(['x', 'col']) },
      },
    });
    expect({
      table: kept(
        q.uncached.select({
          items: [q.uncached.selectStar()],
          from: q.uncached.ident(['db', 't']),
        }),
        qualified,
      ),
      column: kept(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident(['x', 'col']))],
          from: q.uncached.ident(['db', 't']),
        }),
        qualified,
      ),
      joined: kept(
        q.uncached.select({ items: [q.uncached.selectStar()], from: joined }),
        qualified,
      ),
    }).toEqual({ table: ['db.t'], column: ['col', 'db.t'], joined: ['col', 'db.t', 'u'] });
  });

  test('reads a qualified star as a reference to its relation', () => {
    expect(
      kept(q.uncached.select({ items: [q.uncached.selectStar(q.uncached.ident('a'))] }), entries),
    ).toEqual(['a', 'b']);
  });

  test('treats a cte or cse name as a binding, walking only its body', () => {
    const root = q.uncached.select({
      with: {
        entries: [
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('c'),
            q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('b'))] }),
          ),
          q.uncached.cse(q.uncached.unqualifiedIdentifier('a'), q.uncached.number(2)),
        ],
      },
      items: [q.uncached.selectStar()],
    });
    expect(kept(root, entries)).toEqual(['b']);
  });

  test('treats a nested compile level as referencing nothing', () => {
    const level = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.ident('t'),
      context: { timezone: 'UTC' },
    });
    expect(
      kept(q.uncached.select({ items: [q.uncached.selectStar()], from: level }), entries),
    ).toEqual([]);
  });

  test('keeps every entry when it reaches text the dialect cannot analyse', () => {
    expect(kept(select(q.uncached.syntax.expression('a + 1')), entries)).toEqual([
      'a',
      'b',
      'c',
      't',
    ]);
    expect(
      kept(select(q.uncached.ident('c')), [
        ...entries,
        { name: 'a', body: q.uncached.syntax.expression('x') },
      ]),
    ).toEqual(['a', 'b', 'c', 't']);
  });

  test('does not retain partial references when a joined branch cannot be analysed', () => {
    const root = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.join({
        cross: {
          left: q.uncached.ident('t'),
          right: q.uncached.aliasedRelation(
            q.uncached.select({
              items: [q.uncached.selectItem(q.uncached.syntax.expression('unknown'))],
            }),
            q.uncached.unqualifiedIdentifier('sub'),
          ),
        },
      }),
    });
    expect(kept(root, entries)).toEqual(['a', 'b', 'c', 't']);
  });

  test('terminates on a self-referential body', () => {
    expect(
      kept(select(q.uncached.ident('loop')), [{ name: 'loop', body: q.uncached.ident('loop') }]),
    ).toEqual(['loop']);
  });
});

describe('Reachability', () => {
  test('reads bodies added after their names were first referenced', () => {
    const referenced: string[] = [];
    const reach = new Reachability((name) => {
      referenced.push(name);
      if (name === 't') {
        // The table's row scalars and WHERE, added once the table is reached.
        reach.add('t', references(q.uncached.ident('w')));
        reach.add('a', references(q.uncached.ident('b')));
      }
    });
    reach.add('b', references(q.uncached.number(1)));
    reach.add('w', references(q.uncached.number(2)));
    reach.add('unused', references(q.uncached.ident('u')));
    reach.visit(references(select(q.uncached.ident('a'))));
    expect({ kept: [...reach.settle()!].sort(), referenced }).toEqual({
      kept: ['a', 'b', 't', 'w'],
      referenced: ['a', 't', 'w', 'b'],
    });
  });

  test('reports a body it cannot analyse, and names every entry with a body', () => {
    const reach = new Reachability(() => {});
    reach.add('a', references(q.uncached.syntax.expression('x')));
    reach.add('b', references(q.uncached.number(1)));
    reach.visit(references(select(q.uncached.ident('a'))));
    expect({ settled: reach.settle(), names: [...reach.names()].sort() }).toEqual({
      settled: undefined,
      names: ['a', 'b'],
    });
  });
});

describe('findReachableExpressions with invocations', () => {
  test('reads list, optional, and nested slots through the arguments', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const template = q.template(
      'statement',
      { columns: { list: 'select_item' }, where: { optional: 'expression' }, value: 'expression' },
      ({ columns, where, value }, tq) =>
        tq.select({
          items: [tq.selectItem(absolute.nest({ value })), columns],
          from: tq.ident('t'),
          where,
        }),
    );
    const entries: CommonExpressionEntry[] = [
      { name: 'a', body: absolute.bind({ value: q.uncached.ident('b') }) },
      { name: 'b', body: q.uncached.number(1) },
      { name: 'c', body: q.uncached.ident('d') },
      { name: 'd', body: q.uncached.number(2) },
      { name: 'e', body: q.uncached.number(3) },
    ];
    const invocations = [
      template.bind({
        columns: [q.uncached.selectItem(q.uncached.ident('a'))],
        where: undefined,
        value: q.uncached.ident('x'),
      }),
      template.bind({ columns: [], where: q.uncached.ident('c'), value: q.uncached.ident('x') }),
    ];
    const plain = invocations.map((invocation) =>
      kept(expandInvocations(invocation), expandInvocations(entries)),
    );
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) => [
        ...kept(invocation, entries),
        '|',
        ...kept(NodeRead.of(invocation), entries),
      ]),
    );
    expect({ result, builds }).toEqual({
      result: plain.map((names) => [...names, '|', ...names]),
      builds: 0,
    });
    expect(plain).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
});
