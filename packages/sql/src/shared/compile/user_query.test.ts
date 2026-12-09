import { describe, expect, test } from 'vitest';
import { NodeRead } from '../node_read.ts';
import { q } from '../query_node.ts';
import type { QuerySelectNode } from '../query_node.ts';
import { queryTemplate } from '../query_template.ts';
import { outputAliases, selectAliases, soleFromTable } from './user_query.ts';

const tables = new Set(['t', 'db.t']);

describe('soleFromTable', () => {
  test('is the single view table an unaliased FROM names', () => {
    expect(
      soleFromTable(
        q.uncached.select({ items: [q.uncached.selectStar()], from: q.uncached.ident('t') }),
        tables,
      ),
    ).toBe('t');
    expect(
      soleFromTable(
        q.uncached.select({
          items: [q.uncached.selectStar()],
          from: q.uncached.ident(['db', 't']),
        }),
        tables,
      ),
    ).toBe('db.t');
  });

  test('is nothing for a join, an alias, a derived table, an unknown table, or a select with a WITH', () => {
    const star = [q.uncached.selectStar()];
    const join = q.uncached.join({
      cross: { left: q.uncached.ident('t'), right: q.uncached.ident('u') },
    });
    expect(soleFromTable(q.uncached.select({ items: star, from: join }), tables)).toBeUndefined();
    expect(
      soleFromTable(
        q.uncached.select({
          items: star,
          from: q.uncached.aliasedRelation(
            q.uncached.ident('t'),
            q.uncached.unqualifiedIdentifier('x'),
          ),
        }),
        tables,
      ),
    ).toBeUndefined();
    expect(
      soleFromTable(
        q.uncached.select({ items: star, from: q.uncached.select({ items: star }) }),
        tables,
      ),
    ).toBeUndefined();
    expect(
      soleFromTable(q.uncached.select({ items: star, from: q.uncached.ident('u') }), tables),
    ).toBeUndefined();
    expect(
      soleFromTable(
        q.uncached.select({
          with: {
            entries: [q.uncached.cse(q.uncached.unqualifiedIdentifier('x'), q.uncached.number(1))],
          },
          items: star,
          from: q.uncached.ident('t'),
        }),
        tables,
      ),
    ).toBeUndefined();
  });
});

describe('outputAliases', () => {
  test('reads the aliased items and nothing else', () => {
    const select: QuerySelectNode = q.uncached.select({
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.call('count')),
          q.uncached.unqualifiedIdentifier('Total'),
        ),
        q.uncached.selectItem(q.uncached.ident('Total')),
        q.uncached.selectStar(),
      ],
    });
    expect([...outputAliases(select)]).toEqual(['Total']);
  });
});

describe('selectAliases', () => {
  test('reads each aliased expression in the environment of its select, and wraps it on request', () => {
    const template = queryTemplate('statement', { value: 'expression' }, ({ value }, tq) =>
      tq.select({
        items: [
          tq.aliasedSelectItem(
            tq.selectItem(tq.call('lower', [value])),
            tq.unqualifiedIdentifier('lowered'),
          ),
          tq.aliasedSelectItem(tq.selectItem(value), tq.unqualifiedIdentifier('plain')),
        ],
        from: tq.ident('t'),
      }),
    );
    const name = q.uncached.ident('Name');
    const select = template.bind({ value: name }) as QuerySelectNode;
    const aliases = selectAliases(NodeRead.of(select));
    const lowered = aliases.get('lowered')!;
    expect({
      names: [...aliases.keys()],
      lowered: { kind: lowered.kind, inside: !lowered.environment.isEmpty },
      // The slot value reads as itself outside the invocation.
      plain: aliases.get('plain')!.node === name,
      wrapped: lowered.wrapped().structuralKey === q.uncached.call('lower', [name]).structuralKey,
    }).toEqual({
      names: ['lowered', 'plain'],
      lowered: { kind: 'function_call', inside: true },
      plain: true,
      wrapped: true,
    });
  });
});
