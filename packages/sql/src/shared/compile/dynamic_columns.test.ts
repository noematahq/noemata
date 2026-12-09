import { describe, expect, test } from 'vitest';
import type { QueryDialect } from '../query_dialect.ts';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { selectsDynamicColumns } from './dynamic_columns.ts';
import { derivedDialect, structuralDialect } from './test_dialect.ts';

const dynamic = (node: Parameters<typeof selectsDynamicColumns>[0]) =>
  selectsDynamicColumns(node, structuralDialect);

describe('selectsDynamicColumns', () => {
  test('is true for a projection star and a qualified star', () => {
    expect(dynamic(q.uncached.select({ items: [q.uncached.selectStar()] }))).toBe(true);
    expect(
      dynamic(q.uncached.select({ items: [q.uncached.selectStar(q.uncached.ident('t'))] })),
    ).toBe(true);
  });

  test('asks the dialect whether a call matches columns by name', () => {
    // A node keeps its facts for one dialect name, and the derived dialect keeps the base's name.
    const columns = () =>
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.call('COLUMNS', [q.uncached.string('^a')]))],
      });
    expect(dynamic(columns())).toBe(false);
    const matching: QueryDialect = derivedDialect(structuralDialect, {
      isColumnMatcher: (name: string) => name === 'COLUMNS',
    });
    expect(selectsDynamicColumns(columns(), matching)).toBe(true);
  });

  test('is false for references, a count star, and a multiplication', () => {
    expect(
      dynamic(
        q.uncached.select({
          items: [
            q.uncached.selectItem(q.uncached.ident('a')),
            q.uncached.selectItem(q.uncached.aggregate('count', { star: {} })),
            q.uncached.selectItem(
              q.uncached.binary(q.uncached.ident('a'), { multiply: {} }, q.uncached.ident('b')),
            ),
          ],
        }),
      ),
    ).toBe(false);
  });

  test('is true for a star inside a subquery', () => {
    expect(
      dynamic(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('a'))],
          from: q.uncached.select({
            items: [q.uncached.selectStar()],
            from: q.uncached.ident('t'),
          }),
        }),
      ),
    ).toBe(true);
  });

  test('masks a nested compile level, and fails safe on text the dialect cannot analyse', () => {
    const level = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.ident('t'),
      context: { timezone: 'UTC' },
    });
    expect(
      dynamic(
        q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('a'))], from: level }),
      ),
    ).toBe(false);
    expect(dynamic(q.uncached.syntax.statement('SELECT a FROM t'))).toBe(true);
  });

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
    const invocations = [
      template.bind({
        columns: [q.uncached.selectItem(q.uncached.ident('a'))],
        where: undefined,
        value: q.uncached.ident('b'),
      }),
      template.bind({
        columns: [q.uncached.selectStar()],
        where: q.uncached.ident('c'),
        value: q.uncached.ident('b'),
      }),
    ];
    const plain = invocations.map((invocation) => dynamic(expandInvocations(invocation)));
    const { result, builds } = countingBuilds(() => invocations.map(dynamic));
    expect({ result, builds }).toEqual({ result: [false, true], builds: 0 });
    expect(plain).toEqual([false, true]);
  });
});
