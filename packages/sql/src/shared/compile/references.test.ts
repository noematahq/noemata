import { expect, test, vi } from 'vitest';
import { q } from '../query_node.ts';
import { StructuralDialect, structuralDialect } from './test_dialect.ts';
import { entryReferences, findReachableExpressions, NO_REFERENCES } from './reachability.ts';
import { nameReferences } from './user_query.ts';
import { levelNames, levelReferences } from './references.ts';

/** `db.t` in the FROM, `x.col` in an item, `t.*`, and a contextless subquery reading `inner`. */
const select = q.uncached.select({
  items: [
    q.uncached.selectItem(q.uncached.ident(['x', 'col'])),
    q.uncached.selectStar(q.uncached.ident('t')),
  ],
  from: q.uncached.ident(['db', 't']),
  where: q.uncached.in(q.uncached.ident('a'), {
    subquery: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('inner'))] }),
  }),
});

test('one level walk records identifiers by position and nested levels, in source order', () => {
  const level = levelReferences(select, structuralDialect.context);
  expect({
    entries: level.entries.map((entry) =>
      'nested' in entry ? { nested: [entry.nested.node.kind, entry.nested.context] } : entry,
    ),
    opaque: level.opaque,
  }).toEqual({
    entries: [
      { identifier: ['x', 'col'], position: 'value' },
      { identifier: 't', position: 'star' },
      { identifier: ['db', 't'], position: 'relation' },
      { identifier: 'a', position: 'value' },
      { nested: ['select', false] },
    ],
    opaque: false,
  });
});

test('each reader derives its names from the same walk', () => {
  const dialect = new StructuralDialect();
  const walked = vi.spyOn(dialect, 'textFacts');
  const sorted = (names: ReadonlySet<string> | undefined) => (names ? [...names].sort() : names);
  expect({
    facts: sorted(levelNames(select, dialect.context)),
    entries: [
      ...findReachableExpressions(
        entryReferences(select, dialect),
        ['col', 'x.col', 't', 'db.t', 'inner', 'a'].map((name) => ({
          name,
          references: NO_REFERENCES,
        })),
      ),
    ].sort(),
    skip: sorted(nameReferences(select, dialect, 'skip')?.names),
    enter: sorted(nameReferences(select, dialect, 'enter')?.names),
    qualifiers: sorted(nameReferences(select, dialect, 'skip')?.qualifiers),
  }).toEqual({
    facts: ['a', 'col', 'db.t', 't', 'x.col'],
    entries: ['a', 'col', 'db.t', 'inner', 't', 'x.col'],
    skip: ['a', 'db.t', 'inner', 't', 'x.col'],
    enter: ['a', 'db.t', 'inner', 't', 'x.col'],
    qualifiers: ['db', 'x'],
  });
  expect(walked).not.toHaveBeenCalled();
});

test('a level with a context is skipped by every reader except the one that enters all levels', () => {
  const nested = q.uncached.select({
    items: [q.uncached.selectItem(q.uncached.ident('inner'))],
    context: { timezone: 'UTC' },
  });
  const root = q.uncached.select({ items: [q.uncached.selectStar()], from: nested });
  const sorted = (names: ReadonlySet<string> | undefined) => (names ? [...names].sort() : names);
  expect({
    facts: sorted(levelNames(root, structuralDialect.context)),
    skip: sorted(nameReferences(root, structuralDialect, 'skip')?.names),
    enter: sorted(nameReferences(root, structuralDialect, 'enter')?.names),
  }).toEqual({ facts: [], skip: [], enter: ['inner'] });
});

test('opaque text in a nested level reaches the readers that include it', () => {
  const root = q.uncached.select({
    items: [q.uncached.selectStar()],
    where: q.uncached.in(q.uncached.ident('a'), {
      subquery: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.syntax.expression('f(x)'))],
      }),
    }),
  });
  expect({
    facts: levelNames(root, structuralDialect.context),
    skip: nameReferences(root, structuralDialect, 'skip'),
  }).toEqual({ facts: new Set(['a']), skip: undefined });
});
