import { describe, expect, it } from 'vitest';
import { structuralKey } from './compile/with_entries.ts';
import { q, type QueryFunctionCallNode } from './query_node.ts';
import type { QueryNodeBase } from './query_node_base.ts';

describe('q.cached', () => {
  it('returns one node per exact key for nodes built from cached nodes', () => {
    const call = () => q.cached.call('cached_test_f', [q.cached.ident('a'), q.cached.number(1)]);
    const uncached = q.uncached.call('cached_test_f', [
      q.uncached.ident('a'),
      q.uncached.number(1),
    ]);
    expect({
      leaf: q.cached.ident('a') === q.cached.ident('a'),
      parent: call() === call(),
      keys: [
        call().exactKey === uncached.exactKey,
        structuralKey(call()) === structuralKey(uncached),
      ],
      otherContent:
        call() === q.cached.call('cached_test_f', [q.cached.ident('b'), q.cached.number(1)]),
    }).toEqual({
      leaf: true,
      parent: true,
      keys: [true, true],
      otherContent: false,
    });
  });

  it('q.uncached returns the cached node of a body and stores no new node', () => {
    const cachedCall = q.cached.call('cached_test_h', [q.cached.ident('a')]);
    const missed = () => q.uncached.ident('cached_test_never_cached');
    expect({
      leaf: q.uncached.ident('a') === q.cached.ident('a'),
      parent: q.uncached.call('cached_test_h', [q.uncached.ident('a')]) === cachedCall,
      missed: missed() === missed(),
      missedKey: missed().exactKey === q.cached.ident('cached_test_never_cached').exactKey,
    }).toEqual({ leaf: true, parent: true, missed: false, missedKey: true });
  });

  it('builds a new node when the body holds a node the cache did not return', () => {
    const child = q.uncached.ident('cached_test_uncached_child');
    const first = q.cached.call('cached_test_g', [child]);
    expect({
      notCached: first === q.cached.call('cached_test_g', [child]),
      children: first.body.arguments[0] === child,
      key:
        first.exactKey ===
        q.uncached.call('cached_test_g', [q.uncached.ident('cached_test_uncached_child')]).exactKey,
    }).toEqual({ notCached: false, children: true, key: true });
  });

  it('keeps the structural key of a cached wrapper apart from its exact key', () => {
    const inner = q.cached.ident('cached_test_column');
    const native = q.cached.native(inner, 'clickhouse');
    const parent = q.cached.call('abs', [native]);
    expect({
      native: native === q.cached.native(inner, 'clickhouse'),
      structural: structuralKey(parent) === structuralKey(q.uncached.call('abs', [inner])),
      exact: parent.exactKey === q.uncached.call('abs', [inner]).exactKey,
      sameExact:
        parent.exactKey ===
        q.uncached.call('abs', [q.uncached.native(inner, 'clickhouse')]).exactKey,
    }).toEqual({ native: true, structural: true, exact: false, sameExact: true });
  });

  it('returns one native node for an expression in one dialect', () => {
    const inner = q.cached.ident('cached_test_spelled');
    const first = q.cached.native(inner, 'clickhouse');
    expect({
      same: first === q.cached.native(inner, 'clickhouse'),
      key: first.exactKey === q.uncached.native(inner, 'clickhouse').exactKey,
      otherDialect: first === q.cached.native(inner, 'duckdb'),
    }).toEqual({ same: true, key: true, otherDialect: false });
  });

  it('looks up leaf nodes by text, with the exact key of an uncached node', () => {
    const pairs = {
      name: [q.cached.ident('cached_test_a'), q.uncached.ident('cached_test_a')],
      path: [q.cached.ident(['cached_test_a', 'b']), q.uncached.ident(['cached_test_a', 'b'])],
      number: [q.cached.number('1'), q.uncached.number('1')],
      string: [q.cached.string('1'), q.uncached.string('1')],
      bool: [q.cached.bool(false), q.uncached.bool(false)],
      null: [q.cached.null(), q.uncached.null()],
      expression: [
        q.cached.syntax.expression('cached_test_sql'),
        q.uncached.syntax.expression('cached_test_sql'),
      ],
      statement: [
        q.cached.syntax.statement('cached_test_statement'),
        q.uncached.syntax.statement('cached_test_statement'),
      ],
      star: [q.cached.selectStar(), q.uncached.selectStar()],
      qualifiedStar: [
        q.cached.selectStar(q.cached.ident('t')),
        q.uncached.selectStar(q.uncached.unqualifiedIdentifier('t')),
      ],
      pathStar: [
        q.cached.selectStar(q.cached.ident(['db', 't'])),
        q.uncached.selectStar(q.uncached.qualifiedIdentifier(['db', 't'])),
      ],
      interval: [q.cached.interval(1, 'day'), q.uncached.interval(1, 'day')],
      window: [
        q.cached.windowReference(q.cached.unqualifiedIdentifier('w')),
        q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
      ],
    };
    const keys = Object.values(pairs).map(([node]) => node.exactKey);
    expect({
      otherKeys: Object.entries(pairs)
        .filter(([, [node, uncached]]) => node.exactKey !== uncached.exactKey)
        .map(([name]) => name),
      distinct: new Set(keys).size === keys.length,
      cached: q.cached.ident(['cached_test_a', 'b']) === pairs.path[0],
      parent:
        q.cached.call('cached_test_h', [q.cached.ident('cached_test_a')]) ===
        q.cached.call('cached_test_h', [q.cached.ident('cached_test_a')]),
    }).toEqual({
      otherKeys: [],
      distinct: true,
      cached: true,
      parent: true,
    });
  });

  it('caches a node that holds a leaf of q.cached.syntax', () => {
    const call = () =>
      q.cached.call('cached_test_i', [q.cached.syntax.expression('cached_test_x + 1')]);
    const cte = () =>
      q.cached.cte(
        q.cached.unqualifiedIdentifier('cached_test_c'),
        q.cached.syntax.statement('SELECT cached_test_x'),
      );
    expect({ expression: call() === call(), statement: cte() === cte() }).toEqual({
      expression: true,
      statement: true,
    });
  });

  it('caches a node whose binding name is an uncached identifier node', () => {
    const item = q.cached.selectItem(q.cached.ident('a'));
    const first = q.cached.aliasedSelectItem(item, q.uncached.unqualifiedIdentifier('b'));
    const second = q.cached.aliasedSelectItem(item, q.uncached.unqualifiedIdentifier('b'));
    const cte = q.cached.cte(
      q.uncached.unqualifiedIdentifier('c'),
      q.cached.syntax.statement('SELECT 1'),
    );
    expect({
      sameItem: first === second,
      sameCTE:
        cte ===
        q.cached.cte(q.uncached.unqualifiedIdentifier('c'), q.cached.syntax.statement('SELECT 1')),
      // The alias is written inline, so the key equals the uncached node's.
      sameKey:
        first.exactKey ===
        q.uncached.aliasedSelectItem(item, q.uncached.unqualifiedIdentifier('b')).exactKey,
    }).toEqual({ sameItem: true, sameCTE: true, sameKey: true });
  });

  it('does not cache a select or set operation that carries a level context', () => {
    const items = [q.cached.selectItem(q.cached.ident('a'))];
    const context = { timerange: { start: 0, end: 1 } };
    expect({
      plain: q.cached.select({ items }) === q.cached.select({ items }),
      context: q.cached.select({ items, context }) === q.cached.select({ items, context }),
    }).toEqual({ plain: true, context: false });
  });

  it('returns the cached node of a rewritten body, and otherwise a new node that no cache stores', () => {
    const tree = q.cached.call('cached_test_map', [
      q.cached.binary(q.cached.ident('a'), { equal: {} }, q.cached.number(1)),
    ]);
    const toB = (node: QueryFunctionCallNode): QueryFunctionCallNode =>
      node.mapChildren(function map(child): QueryNodeBase<string, unknown> {
        return child === q.cached.ident('a')
          ? q.cached.ident('b')
          : child.mapChildren(map, undefined);
      }, undefined);
    const before = { same: toB(tree) === toB(tree) };
    const cachedB = q.cached.call('cached_test_map', [
      q.cached.binary(q.cached.ident('b'), { equal: {} }, q.cached.number(1)),
    ]);
    expect({
      before,
      same: toB(tree) === toB(tree),
      cached: toB(tree) === cachedB,
    }).toEqual({ before: { same: false }, same: true, cached: true });
  });

  it('binds a template body to the cached node of the bound body', () => {
    const template = q.template('expression', { value: 'expression' }, ({ value }, tq) =>
      tq.binary(q.cached.ident('cached_test_bound'), { equal: {} }, value),
    );
    const cached = q.cached.binary(
      q.cached.ident('cached_test_bound'),
      { equal: {} },
      q.cached.number(7),
    );
    expect(template.boundRoot([q.cached.number(7)])).toBe(cached);
  });
});
