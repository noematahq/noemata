import { describe, expect, it } from 'vitest';
import {
  levelContext,
  q,
  withLevelContext,
  type QueryNode,
  type QueryRenderContext,
  type QuerySelectNode,
} from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from './dialect.ts';
import { LEVEL_MARK_START } from './print_marks.ts';

const dialect = new ClickHouseDialect();

const WINDOW: QueryRenderContext = { transform: { window: { value: 6, unit: 'hours' } } };
const SHIFTED: QueryRenderContext = { transform: { shift: 'previous_period' } };

function level(table: string, context: QueryRenderContext): QuerySelectNode {
  const { body: select } = q.uncached.select({
    items: [q.uncached.selectItem(q.uncached.ident('a'))],
    from: q.uncached.ident(table),
  });
  return q.uncached.select({ ...select, context });
}

/** The level contexts of `node`'s query levels, in pre-order. */
function contexts(node: unknown, out: (QueryRenderContext | undefined)[] = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => contexts(child, out));
    return out;
  }
  if (node === null || typeof node !== 'object') {
    return out;
  }
  if ('kind' in node && (node.kind === 'select' || node.kind === 'set_operation')) {
    out.push(levelContext(node as QueryNode));
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'context') {
      contexts(value, out);
    }
  }
  return out;
}

describe('level contexts', () => {
  const root = withLevelContext(
    q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.join({
        left: {
          left: q.uncached.aliasedRelation(
            level('logs', WINDOW),
            q.uncached.unqualifiedIdentifier('l'),
          ),
          right: q.uncached.aliasedRelation(
            level('spans', SHIFTED),
            q.uncached.unqualifiedIdentifier('s'),
          ),
          condition: { using: { columns: ['a'] } },
        },
      }),
    }),
    { resolution: 'high' },
  );

  it('records the offset of each nested level with its own context, but not the root', () => {
    const rendered = dialect.render(root, { levels: true });
    expect(rendered.sql).not.toContain(LEVEL_MARK_START);
    expect(
      rendered.levels?.map(({ offset, context }) => ({
        text: rendered.sql.slice(offset, offset + 20),
        context,
      })),
    ).toEqual([
      { text: 'SELECT a FROM logs) ', context: WINDOW },
      { text: 'SELECT a FROM spans)', context: SHIFTED },
    ]);
  });

  it('renders the same SQL with and without levels', () => {
    expect(dialect.render(root, { levels: true }).sql).toBe(dialect.render(root).sql);
    expect(dialect.render(root)).not.toHaveProperty('levels');
  });

  it('gives each parsed level the context recorded at its offset', () => {
    const { sql, levels } = dialect.render(root, { levels: true });
    expect(contexts(dialect.parseOrRaw(q.uncached, sql, undefined, levels))).toEqual([
      undefined,
      WINDOW,
      SHIFTED,
    ]);
    expect(contexts(dialect.parseOrRaw(q.uncached, sql))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('shifts recorded offsets past inlined identifier parameters', () => {
    const statement = 'SELECT a FROM {t:Identifier} AS x, (SELECT a FROM logs) AS y';
    const offset = statement.indexOf('SELECT a FROM logs');
    expect(
      contexts(
        dialect.parseOrRaw(q.uncached, statement, { t: 'a_much_longer_table_name' }, [
          { offset, kind: 'select', context: WINDOW },
        ]),
      ),
    ).toEqual([undefined, WINDOW]);
  });

  it('tells a set operation from its first select, which start at the same offset', () => {
    const { body: set_operation } = q.uncached.setOperation({
      left: level('logs', WINDOW),
      operator: { union: {} },
      quantifier: { all: {} },
      right: level('spans', SHIFTED),
    });
    const outer = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.aliasedRelation(
        q.uncached.setOperation(set_operation),
        q.uncached.unqualifiedIdentifier('u'),
      ),
    });
    const { sql, levels } = dialect.render(outer, { levels: true });
    expect(levels?.map(({ kind, context }) => ({ kind, context }))).toEqual([
      { kind: 'select', context: WINDOW },
      { kind: 'select', context: SHIFTED },
    ]);
    expect(contexts(dialect.parseOrRaw(q.uncached, sql, undefined, levels))).toEqual([
      undefined,
      undefined,
      WINDOW,
      SHIFTED,
    ]);

    const union = q.uncached.setOperation({ ...set_operation, context: SHIFTED });
    const scoped = dialect.render(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.aliasedRelation(union, q.uncached.unqualifiedIdentifier('u')),
      }),
      { levels: true },
    );
    expect(contexts(dialect.parseOrRaw(q.uncached, scoped.sql, undefined, scoped.levels))).toEqual([
      undefined,
      SHIFTED,
      WINDOW,
      SHIFTED,
    ]);
  });

  it('reports no levels when the query text contains the mark character', () => {
    const nul = withLevelContext(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.string('a\u0000b'))],
        from: q.uncached.ident('logs'),
      }),
      WINDOW,
    );
    const outer = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.aliasedRelation(nul as never, q.uncached.unqualifiedIdentifier('n')),
    });
    const rendered = dialect.render(outer, { levels: true });
    expect(rendered).toEqual({ ...dialect.render(outer), levels: [] });
  });
});
