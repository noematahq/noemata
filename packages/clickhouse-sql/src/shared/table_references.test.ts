import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import { levelReferences } from '@noemata/sql/compile/references.ts';
import { clickhouseDialect } from './dialect.ts';

function tables(sql: string): string[] {
  return [
    ...referencedTables(clickhouseDialect.parseOrThrow(q.uncached, sql), clickhouseDialect.context),
  ].sort();
}

describe('analysis tables through the ClickHouse dialect', () => {
  it('reads the relations of FROM, joins, subqueries, and set operations', () => {
    expect(tables('SELECT * FROM spans')).toEqual(['spans']);
    expect(tables('SELECT * FROM spans s JOIN services v ON s.ServiceName = v.Name')).toEqual([
      'services',
      'spans',
    ]);
    expect(tables('SELECT * FROM spans, spans')).toEqual(['spans']);
    expect(tables('SELECT * FROM (SELECT * FROM spans) AS sub')).toEqual(['spans']);
    expect(tables('SELECT * FROM spans WHERE id IN (SELECT id FROM slow)')).toEqual([
      'slow',
      'spans',
    ]);
    expect(tables('SELECT (SELECT max(x) FROM other) FROM spans')).toEqual(['other', 'spans']);
    expect(tables('SELECT * FROM spans UNION ALL SELECT * FROM logs')).toEqual(['logs', 'spans']);
  });

  it('counts a qualified name by its last segment and never reports an alias', () => {
    expect(tables('SELECT * FROM default.spans AS s')).toEqual(['spans']);
    expect(tables('SELECT s.Duration FROM spans AS s')).toEqual(['spans']);
  });

  it('excludes the names a WITH binds and reads the tables of its bodies', () => {
    expect(tables('WITH recent AS (SELECT * FROM spans) SELECT * FROM recent')).toEqual(['spans']);
    expect(
      tables('WITH a AS (SELECT * FROM spans), b AS (SELECT * FROM a) SELECT * FROM b'),
    ).toEqual(['spans']);
    expect(tables('WITH 1 AS one SELECT one FROM spans')).toEqual(['spans']);
  });

  it('does not read a table out of an expression or a column qualifier', () => {
    expect(tables('SELECT other.Duration FROM spans')).toEqual(['spans']);
    expect(tables('SELECT quantile(0.5)(x) FROM spans')).toEqual(['spans']);
  });

  it('asks the dialect for the tables of an opaque statement', () => {
    expect(tables('SELECT * FROM spans LIMIT 1 WITH TIES')).toEqual(['spans']);
    expect(tables('SELECT * FROM spans SETTINGS max_threads = 1')).toEqual(['spans']);
    const gap = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.syntax.statement('SELECT * FROM other LIMIT 1 WITH TIES'),
    });
    expect([...referencedTables(gap, clickhouseDialect.context)]).toEqual(['other']);
  });

  it('reads exactly the table of an opaque relation the parser accepts', () => {
    // The IR keeps unsupported relation modifiers as text.
    expect(tables('SELECT * FROM spans FINAL')).toEqual(['spans']);
    for (const relation of ['spans FINAL', 'spans SAMPLE 0.1', 'default.spans FINAL']) {
      const gap = q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.syntax.relation(relation),
      });
      expect([...referencedTables(gap, clickhouseDialect.context)]).toEqual(['spans']);
    }
    const fn = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.syntax.relation('numbers(10)'),
    });
    expect([...referencedTables(fn, clickhouseDialect.context)]).toEqual([]);
  });

  it('reads the table a table function names in its table argument', () => {
    expect(tables('SELECT * FROM clusterAllReplicas(default, system.query_log)')).toEqual([
      'query_log',
    ]);
    expect(tables("SELECT * FROM clusterAllReplicas('default', 'system', 'query_log')")).toEqual([
      'query_log',
    ]);
    expect(tables("SELECT * FROM cluster('default', system.query_log, rand())")).toEqual([
      'query_log',
    ]);
    // `merge` and `numbers` name no single table; their arguments are values.
    expect(tables("SELECT * FROM clusterAllReplicas(c, merge('system', '^query_log$'))")).toEqual(
      [],
    );
    expect(tables('SELECT * FROM numbers(n)')).toEqual([]);
    expect(
      tables('SELECT * FROM numbers((SELECT count() FROM spans)) AS n JOIN logs ON n.number = 1'),
    ).toEqual(['logs', 'spans']);
  });

  it('reads the tables of a subquery an opaque expression carries', () => {
    expect(
      tables('SELECT * FROM spans WHERE id IN (SELECT id FROM ext SETTINGS max_threads = 1)'),
    ).toEqual(['ext', 'spans']);
    expect(tables('SELECT * FROM spans WHERE id IN (SELECT id FROM ext LIMIT 1 BY id)')).toEqual([
      'ext',
      'spans',
    ]);
    expect(tables('SELECT (SELECT max(x) FROM ext PREWHERE p) FROM spans')).toEqual([
      'ext',
      'spans',
    ]);
    expect(tables('SELECT quantile(0.5)(x) FROM spans')).toEqual(['spans']);
  });

  describe('template invocations', () => {
    const window = { timerange: { start: 0, end: 60_000 }, timezone: 'UTC' as const };
    const level = q
      .template('statement', { window: 'context' }, ({ window }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: tq.ident('spans'),
          where: tq.in(tq.ident('id'), {
            subquery: tq.select({ items: [tq.selectItem(tq.ident('id'))], from: tq.ident('slow') }),
          }),
          context: window,
        }),
      )
      .prepare();

    it('reads the prepared body of each invocation when every slot value is a level context', () => {
      const a = level.bind({ window });
      const b = level.bind({ window: { ...window, timerange: { start: 60_000, end: 120_000 } } });
      expect([...referencedTables(a, clickhouseDialect.context)].sort()).toEqual(['slow', 'spans']);
      expect([...referencedTables(b, clickhouseDialect.context)].sort()).toEqual(['slow', 'spans']);
    });

    it('reads the tables of a relation bound to a slot', () => {
      const source = q
        .template(
          'statement',
          { source: 'relation', window: 'context' },
          ({ source, window }, tq) =>
            tq.select({ items: [tq.selectStar()], from: source, context: window }),
        )
        .prepare();
      expect([
        ...referencedTables(
          source.bind({ source: q.uncached.ident('logs'), window }),
          clickhouseDialect.context,
        ),
      ]).toEqual(['logs']);
      expect([
        ...referencedTables(
          source.bind({ source: q.uncached.ident('spans'), window }),
          clickhouseDialect.context,
        ),
      ]).toEqual(['spans']);
      expect(
        [
          ...referencedTables(
            source.bind({
              source: q.uncached.syntax.statement(
                'SELECT * FROM spans s JOIN services v ON s.ServiceName = v.Name',
              ),
              window,
            }),
            clickhouseDialect.context,
          ),
        ].sort(),
      ).toEqual(['services', 'spans']);
    });

    it('reads the tables of each list element bound to a slot', () => {
      const columns = q
        .template('statement', { columns: { list: 'select_item' } }, ({ columns }, tq) =>
          tq.select({ items: columns, from: tq.ident('spans') }),
        )
        .prepare();
      const latest = q.uncached.selectItem(
        q.uncached.scalarSubquery(
          q.uncached.select({
            items: [q.uncached.selectItem(q.uncached.ident('max_ts'))],
            from: q.uncached.ident('rollup'),
          }),
        ),
      );
      expect(
        [
          ...referencedTables(
            columns.bind({ columns: [q.uncached.selectStar(), latest] }),
            clickhouseDialect.context,
          ),
        ].sort(),
      ).toEqual(['rollup', 'spans']);
      expect([
        ...referencedTables(
          columns.bind({ columns: [q.uncached.selectStar()] }),
          clickhouseDialect.context,
        ),
      ]).toEqual(['spans']);
    });

    it('reads the value of a template whose body is one slot as the statement itself', () => {
      const statement = q.template('relation', { query: 'relation' }, ({ query }) => query);
      const text = q.uncached.syntax.statement(
        'SELECT * FROM spans s JOIN services v ON s.ServiceName = v.Name',
      );
      expect({
        bound: [
          ...referencedTables(statement.bind({ query: text }), clickhouseDialect.context),
        ].sort(),
        text: [...referencedTables(text, clickhouseDialect.context)].sort(),
      }).toEqual({ bound: ['services', 'spans'], text: ['services', 'spans'] });
    });

    it('reads a slot that an enclosing template forwards to a composed template', () => {
      const child = q.template('statement', { source: 'relation' }, ({ source }, tq) =>
        tq.select({ items: [tq.selectStar()], from: source }),
      );
      const parent = q
        .template('statement', { source: 'relation' }, ({ source }, tq) =>
          tq.select({
            items: [tq.selectStar()],
            from: tq.aliasedRelation(
              child.compose({ source }),
              q.uncached.unqualifiedIdentifier('inner'),
            ),
          }),
        )
        .prepare();
      expect([
        ...referencedTables(
          parent.bind({ source: q.uncached.ident('logs') }),
          clickhouseDialect.context,
        ),
      ]).toEqual(['logs']);
    });
    it('reads the tables of an invocation below a node on each read', () => {
      const source = q
        .template('statement', { source: 'relation' }, ({ source }, tq) =>
          tq.select({ items: [tq.selectStar()], from: source }),
        )
        .prepare();
      const statement = q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.aliasedRelation(
          source.bind({ source: q.uncached.ident('logs') }),
          q.uncached.unqualifiedIdentifier('inner'),
        ),
        where: q.uncached.in(q.uncached.ident('id'), {
          subquery: q.uncached.select({
            items: [q.uncached.selectItem(q.uncached.ident('id'))],
            from: q.uncached.ident('slow'),
          }),
        }),
      });
      expect({
        tables: [...referencedTables(statement, clickhouseDialect.context)].sort(),
        parsed: tables(
          'SELECT * FROM (SELECT * FROM logs) AS inner WHERE id IN (SELECT id FROM slow)',
        ),
      }).toEqual({ tables: ['logs', 'slow'], parsed: ['logs', 'slow'] });
    });
  });
});

describe('table function arguments in the level walk', () => {
  it('reads the table argument as a relation, then the other arguments as values', () => {
    const statement = clickhouseDialect.parseOrThrow(
      q.uncached,
      "SELECT * FROM clusterAllReplicas(_cluster_name, system.query_log) AS a JOIN clusterAllReplicas(_cluster_name, merge('system', concat('^', _log))) AS b ON a.x = b.x",
    );
    const level = levelReferences(statement, clickhouseDialect.context);
    expect(level.entries.filter((entry) => 'identifier' in entry)).toEqual([
      { identifier: ['system', 'query_log'], position: 'relation' },
      { identifier: '_cluster_name', position: 'value' },
      { identifier: '_cluster_name', position: 'value' },
      { identifier: '_log', position: 'value' },
      { identifier: ['a', 'x'], position: 'value' },
      { identifier: ['b', 'x'], position: 'value' },
    ]);
  });
});
