import { describe, expect, it } from 'vitest';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryNode, QuerySelectNode } from '@noemata/sql/query_node.ts';
import { selectsDynamicColumns } from '@noemata/sql/compile/dynamic_columns.ts';
import { entryReferences, findReachableExpressions } from '@noemata/sql/compile/reachability.ts';
import { outputAliases, soleFromTable, userSelect } from '@noemata/sql/compile/user_query.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return testDialect.parseOrRaw(q.uncached, fragment.sql, fragment.parameters);
}

/** A statement as a nested compile level: its select carrying a render context of its own. */
function level(sql: string): QuerySelectNode {
  const node = parsed(sql);
  if (!(node.kind === 'select')) {
    throw new Error('expected a select');
  }
  return q.uncached.select({ ...node.body, context: { timezone: 'UTC' } });
}

/** A `WITH` entry by its name and body. */
interface CommonExpressionEntry {
  name: string;
  body: QueryNode;
}

function kept(root: QueryNode, entries: CommonExpressionEntry[]): string[] {
  return [
    ...findReachableExpressions(
      entryReferences(root, testDialect),
      entries.map(({ name, body }) => ({ name, references: entryReferences(body, testDialect) })),
    ),
  ].sort();
}

describe('findReachableExpressions', () => {
  it('reaches through a select node, and reads a qualified star as a table reference', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: q.uncached.syntax.statement('(SELECT * FROM otel_traces)') },
      { name: 'Errors', body: q.uncached.syntax.expression("countIf(StatusCode = 'Error')") },
      { name: 'Unused', body: q.uncached.syntax.expression('count()') },
    ];
    expect(
      kept(
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('Errors'))],
          from: q.uncached.ident('spans'),
          where: q.uncached.binary(q.uncached.ident('x'), { equal: {} }, q.uncached.number(1)),
        }),
        entries,
      ),
    ).toEqual(['Errors', 'spans']);
    expect(
      kept(
        q.uncached.select({ items: [q.uncached.selectStar(q.uncached.ident('spans'))] }),
        entries,
      ),
    ).toEqual(['spans']);
  });

  it('treats a literal as a value, never a reference', () => {
    expect(
      kept(q.uncached.binary(q.uncached.ident('Errors'), { add: {} }, q.uncached.number(1)), [
        { name: 'Errors', body: q.uncached.syntax.expression('countIf(IsError)') },
        { name: 'IsError', body: q.uncached.syntax.expression("StatusCode = 'Error'") },
      ]),
    ).toEqual(['Errors', 'IsError']);
    expect(
      kept(q.uncached.string('Errors'), [
        { name: 'Errors', body: q.uncached.syntax.expression('count()') },
      ]),
    ).toEqual([]);
  });

  it('drops entries the root query never references', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: parsed('SELECT * FROM otel_traces') },
      { name: 'logs', body: parsed('SELECT * FROM otel_logs') },
    ];
    expect(kept(parsed('SELECT * FROM spans'), entries)).toEqual(['spans']);
  });

  it('matches a structural identifier reference exactly', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: parsed('SELECT * FROM otel_traces') },
      { name: 'logs', body: parsed('SELECT * FROM otel_logs') },
    ];
    const root = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.ident('spans'),
    });
    expect(kept(root, entries)).toEqual(['spans']);
  });

  it('matches a qualified column by its leaf, but a qualified FROM table by its full name', () => {
    // In `FROM`, `["db", "spans"]` names a physical table and does not match
    // either `spans` or `db`. As a column path, it can reference `spans` on
    // relation `db`.
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: q.uncached.syntax.expression('count()') },
      { name: 'db', body: q.uncached.syntax.expression('count()') },
    ];
    const path = q.uncached.ident(['db', 'spans']);
    expect({
      table: kept(q.uncached.select({ items: [q.uncached.selectStar()], from: path }), entries),
      column: kept(
        q.uncached.select({ items: [q.uncached.selectItem(path)], from: q.uncached.ident('t') }),
        entries,
      ),
    }).toEqual({ table: [], column: ['spans'] });
  });

  it('matches a qualified-name table CTE referenced by a qualified identifier path', () => {
    // A table CTE keyed by the joined `db.tbl` name is matched by the joined
    // form of a structural qualified reference, not just its leaf.
    const entries: CommonExpressionEntry[] = [
      { name: 'db.spans', body: q.uncached.syntax.expression('count()') },
      { name: 'logs', body: q.uncached.syntax.expression('count()') },
    ];
    const root = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.ident(['db', 'spans']),
    });
    expect(kept(root, entries)).toEqual(['db.spans']);
  });

  it('keeps a qualified-name table CTE referenced by raw SQL', () => {
    // A table CTE is keyed by the joined `db.tbl` name the view authored, but
    // the lexer splits the raw-SQL reference into `db` `.` `tbl`. The dotted
    // run must be rejoined so the entry — carrying that table's WHERE/scalar
    // bindings — is retained rather than pruned.
    const entries: CommonExpressionEntry[] = [
      {
        name: 'frames_it_ds_x.otel_traces',
        body: q.uncached.syntax.statement('SELECT * FROM otel_traces'),
      },
      { name: 'logs', body: parsed('SELECT * FROM otel_logs') },
    ];
    const root = parsed('SELECT avg(DurationValue) AS avgDur FROM frames_it_ds_x.otel_traces');
    expect(kept(root, entries)).toEqual(['frames_it_ds_x.otel_traces']);
  });

  it('rejoins quoted, backtick, and spaced qualified references to the bare CTE key', () => {
    // The lexer strips identifier quotes and whitespace, so every surface form
    // of a `db.tbl` reference normalizes to the same bare key the CTE is keyed
    // by. Locks that behavior — it is load-bearing yet invisible in the code.
    const entries: CommonExpressionEntry[] = [
      { name: 'mydb.otel_traces', body: q.uncached.syntax.statement('SELECT 1') },
    ];
    const forms = {
      'quoted-parts': 'SELECT * FROM "mydb"."otel_traces"',
      backtick: 'SELECT * FROM `mydb`.`otel_traces`',
      'quoted-whole': 'SELECT * FROM "mydb.otel_traces"',
      spaced: 'SELECT * FROM mydb . otel_traces',
    };
    const result = Object.fromEntries(
      Object.entries(forms).map(([label, sql]) => [label, kept(parsed(sql), entries)]),
    );
    expect(result).toEqual({
      'quoted-parts': ['mydb.otel_traces'],
      backtick: ['mydb.otel_traces'],
      'quoted-whole': ['mydb.otel_traces'],
      spaced: ['mydb.otel_traces'],
    });
  });

  it('does not treat a param value as a reference', () => {
    // A bound value that happens to equal an entry name is not a reference.
    const entries: CommonExpressionEntry[] = [
      { name: 'Total', body: q.uncached.syntax.expression('count()') },
    ];
    const root = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('x'))],
      from: q.uncached.ident('t'),
      where: q.uncached.binary(
        q.uncached.ident('y'),
        { equal: {} },
        q.uncached.param('p', 'Total', 'string'),
      ),
    });
    expect(kept(root, entries)).toEqual([]);
  });

  it('keeps an entry referenced transitively through a structured entry body', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'cse_start', body: q.uncached.syntax.expression('now() - INTERVAL 1 HOUR') },
      {
        name: 'spans',
        body: structuredQueryToNode({
          select: ['*'],
          from: q.uncached.ident('otel_traces'),
          where: 'Timestamp > cse_start',
        }),
      },
      { name: 'unused', body: parsed('SELECT * FROM otel_metrics') },
    ];
    // `cse_start` is referenced only by the `spans` body, not the root.
    expect(kept(parsed('SELECT * FROM spans'), entries)).toEqual(['cse_start', 'spans']);
  });

  it('follows multi-hop scalar dependency chains through raw bodies', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'a', body: q.uncached.syntax.expression('b + 1') },
      { name: 'b', body: q.uncached.syntax.expression('c * 2') },
      { name: 'c', body: q.uncached.syntax.expression('count()') },
      { name: 'd', body: q.uncached.syntax.expression('sum(x)') },
    ];
    expect(kept(parsed('SELECT a FROM t'), entries)).toEqual(['a', 'b', 'c']);
  });

  it('descends through a macro into its source expression', () => {
    // A `time_bucket` wrapping a `q.uncached.ident('Timestamp')` source — the walker
    // visits the source and finds the reference.
    const entries: CommonExpressionEntry[] = [
      { name: 'Timestamp', body: q.uncached.syntax.expression('ts') },
    ];
    const root = q.uncached.timeBucket(
      q.uncached.ident('Timestamp'),
      q.uncached.interval(1, 'minute'),
      q.uncached.string('UTC'),
    );
    expect(kept(root, entries)).toEqual(['Timestamp']);
  });

  it('treats a macro over a literal (time_interval) as referencing nothing', () => {
    const root = q.uncached.timeInterval(q.uncached.number(60_000));
    expect(
      kept(root, [{ name: 'anything', body: q.uncached.syntax.expression('count()') }]),
    ).toEqual([]);
  });

  it('does not keep an entry alive through a self-reference in its own body', () => {
    // Neither entry is reached from the root, so a body that names itself
    // must not bootstrap the entry into the kept set.
    const entries: CommonExpressionEntry[] = [
      { name: 'a', body: parsed('SELECT * FROM a') },
      { name: 'b', body: parsed('SELECT * FROM b') },
    ];
    expect(kept(parsed('SELECT 1'), entries)).toEqual([]);
  });

  it('terminates on a self-referential body and keeps the referenced entry', () => {
    expect(
      kept(parsed('SELECT * FROM a'), [{ name: 'a', body: parsed('SELECT * FROM a') }]),
    ).toEqual(['a']);
  });

  it('keeps a CSE referenced only through a dict ORDER BY (structural identifier)', () => {
    // A dict `order_by` lowers its column to a `q.uncached.ident` node, not a
    // `{sort_column:Identifier}` placeholder — so the reference is carried as
    // structural data and matched exactly, never lost to tokenization.
    const entries: CommonExpressionEntry[] = [
      { name: 'Total', body: q.uncached.syntax.expression('count()') },
    ];
    const root = structuredQueryToNode({
      select: ['Service'],
      from: q.uncached.ident('spans'),
      order_by: { by: { Total: 'desc' } },
    });
    expect(kept(root, entries)).toEqual(['Total']);
  });

  it('inlines {name:Identifier} placeholders in raw/opaque leaves before matching', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: parsed('SELECT * FROM otel_traces') },
      { name: 'logs', body: parsed('SELECT * FROM otel_logs') },
    ];
    const root = parsed({
      sql: 'SELECT * FROM {tbl:Identifier}',
      parameters: { tbl: 'spans' },
    });
    expect(kept(root, entries)).toEqual(['spans']);
  });

  it('matches a name the lexer classifies as a keyword (text fallback)', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'Timestamp', body: q.uncached.syntax.expression('max(ts)') },
    ];
    expect(kept(parsed('SELECT Timestamp FROM t'), entries)).toEqual(['Timestamp']);
  });

  it('does not treat a name inside a string literal as a reference', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: q.uncached.syntax.expression('count()') },
    ];
    expect(kept(parsed("SELECT 1 FROM t WHERE service = 'spans'"), entries)).toEqual([]);
  });

  it('keeps everything when the root query cannot be tokenized', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'x', body: q.uncached.syntax.expression('count()') },
    ];
    expect(kept(parsed('SELECT "unterminated'), entries)).toEqual(['x']);
  });

  it('keeps everything when a reachable entry body cannot be tokenized', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'bad', body: parsed('SELECT "unterminated') },
      { name: 'other', body: q.uncached.syntax.expression('count()') },
    ];
    expect(kept(parsed('SELECT * FROM bad'), entries)).toEqual(['bad', 'other']);
  });

  it('ignores tokenization failures in entries that are never reached', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'good', body: q.uncached.syntax.expression('count()') },
      { name: 'bad', body: parsed('SELECT "unterminated') },
    ];
    expect(kept(parsed('SELECT * FROM good'), entries)).toEqual(['good']);
  });

  it('scans every body when a name is bound more than once', () => {
    // `dup` is bound twice; its first body references `helper`. Scanning only
    // one body (a last-wins map) would wrongly drop `helper`.
    const entries: CommonExpressionEntry[] = [
      { name: 'dup', body: q.uncached.syntax.expression('helper + 1') },
      { name: 'helper', body: q.uncached.syntax.expression('count()') },
      { name: 'dup', body: parsed('SELECT 1 FROM phys') },
    ];
    expect(kept(parsed('SELECT dup FROM t'), entries)).toEqual(['dup', 'helper']);
  });

  it('treats a nested compile level as referencing nothing', () => {
    // The level's body names both entries — `spans` as its own WITH binding,
    // `logs` as a physical FROM — but the level compiles against its own
    // spec; counting its references here would re-emit sibling CTEs around
    // it, which is exactly the capture the level boundary prevents.
    const entries: CommonExpressionEntry[] = [
      { name: 'spans', body: q.uncached.syntax.expression('count()') },
      { name: 'logs', body: q.uncached.syntax.expression('count()') },
    ];
    const root = structuredQueryToNode({
      select: [{ as: { total: 'count()' } }],
      from: level('WITH spans AS (SELECT 1 FROM logs) SELECT * FROM spans'),
    });
    expect(kept(root, entries)).toEqual([]);
  });

  it("does not fall back to keep-all for a structured query with its own WITH (a cte node's name is a binding)", () => {
    // The lowered tree contains a `cte` node; previously that variant was
    // unanalysable → every entry kept. Its body's references count, its bound
    // name does not.
    const entries: CommonExpressionEntry[] = [
      { name: 'referenced_by_body', body: q.uncached.syntax.expression('count()') },
      { name: 'mine', body: q.uncached.syntax.expression('count()') },
      { name: 'unrelated', body: q.uncached.syntax.expression('count()') },
    ];
    const root = structuredQueryToNode({
      with: { mine: { cte: { sql: 'SELECT x FROM referenced_by_body' } } },
      select: [{ as: { total: 'count()' } }],
      from: 'somewhere',
    });
    expect(kept(root, entries)).toEqual(['referenced_by_body']);
  });

  it('does not fall back to keep-all for a windowed select (window node parts are walked)', () => {
    const entries: CommonExpressionEntry[] = [
      { name: 'Service', body: q.uncached.syntax.expression('count()') },
      { name: 'unrelated', body: q.uncached.syntax.expression('count()') },
    ];
    const root = structuredQueryToNode({
      select: [{ as: { running: ['sum(x)', { over: { partition_by: 'Service' } }] } }],
      from: 'somewhere',
    });
    expect(kept(root, entries)).toEqual(['Service']);
  });
});

describe('soleFromTable', () => {
  const tables = new Set(['logs', 'system.metric_log']);
  const sole = (query: QueryNode) => {
    const normalized = query.parseStatement(testDialect.context);
    return normalized.kind === 'select' ? soleFromTable(normalized, tables) : undefined;
  };

  it('reads the single view table a select reads FROM', () => {
    expect(sole(structuredQueryToNode({ from: 'logs' }))).toBe('logs');
    expect(sole(parsed('SELECT count() FROM logs GROUP BY ServiceName'))).toBe('logs');
    expect(sole(parsed('SELECT * FROM system.metric_log'))).toBe('system.metric_log');
    expect(sole(parsed('SELECT * FROM `system`.`metric_log`'))).toBe('system.metric_log');
  });

  it('names nothing for a JOIN, an aliased table, a derived table, or a table the view does not own', () => {
    expect(sole(parsed('SELECT * FROM logs l JOIN spans s ON l.id = s.id'))).toBeUndefined();
    expect(sole(parsed('SELECT * FROM logs AS l'))).toBeUndefined();
    expect(sole(parsed('SELECT * FROM (SELECT * FROM logs)'))).toBeUndefined();
    expect(sole(parsed('SELECT * FROM other'))).toBeUndefined();
  });

  it('names nothing for a select with its own WITH, whose entries may read other tables', () => {
    expect(sole(parsed('WITH x AS (SELECT 1) SELECT * FROM logs'))).toBeUndefined();
  });
});

describe('QueryNodeBase.parseStatement', () => {
  it('parses the text in every slot of a structured query in place, to the structure of its position', () => {
    const query = structuredQueryToNode({
      with: { recent: { cte: 'SELECT 1 AS x' }, peak: { cse: 'max(Duration)' } },
      select: [{ as: { total: 'count()' } }, 'Model'],
      from: '`system`.`metric_log`',
      where: "Level = 'error'",
      group_by: 'Model',
      order_by: { by: { total: 'desc' } },
    });
    const node = query.parseStatement(testDialect.context);
    expect(node).toBe(query);
    // The structural text holds each child's structural key, which reads a parsed leaf's parse.
    expect(JSON.parse(node.structuralText())).toEqual(
      JSON.parse(
        q.uncached
          .select({
            with: {
              entries: [
                q.uncached.cte(
                  q.uncached.unqualifiedIdentifier('recent'),
                  q.uncached.select({
                    items: [
                      q.uncached.aliasedSelectItem(
                        q.uncached.selectItem(q.uncached.number('1')),
                        q.uncached.unqualifiedIdentifier('x'),
                      ),
                    ],
                  }),
                ),
                q.uncached.cse(
                  q.uncached.unqualifiedIdentifier('peak'),
                  q.uncached.aggregate('max', { expressions: [q.uncached.ident('Duration')] }),
                ),
              ],
            },
            items: [
              q.uncached.aliasedSelectItem(
                q.uncached.selectItem(q.uncached.aggregate('count', { star: {} })),
                q.uncached.unqualifiedIdentifier('total'),
              ),
              q.uncached.selectItem(q.uncached.ident('Model')),
            ],
            from: q.uncached.ident(['system', 'metric_log']),
            where: q.uncached.binary(
              q.uncached.ident('Level'),
              { equal: {} },
              q.uncached.string('error'),
            ),
            group_by: [q.uncached.ident('Model')],
            order_by: [q.uncached.sort(q.uncached.ident('total'), { direction: { desc: {} } })],
          })
          .structuralText(),
      ),
    );
  });

  it('keeps text it cannot read raw, a relation that is more than a name raw, and a sealed body closed', () => {
    const node = structuredQueryToNode({
      select: [{ as: { s: 'x ->' } }],
      from: 'logs FINAL',
      where: 'a OR',
    }).parseStatement(testDialect.context);
    expect(node).toEqual(
      q.uncached.select({
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.syntax.expression('x ->')),
            q.uncached.unqualifiedIdentifier('s'),
          ),
        ],
        from: q.cached.syntax.relation('logs FINAL'),
        where: q.uncached.syntax.expression('a OR'),
      }),
    );
    // A nested level's text is read like any other: the level compiles once
    // the whole tree is parsed.
    const nested = level('SELECT 1');
    expect(structuredQueryToNode({ from: nested }).parseStatement(testDialect.context)).toEqual(
      q.uncached.select({ items: [q.uncached.selectStar()], from: nested }),
    );
  });
});

describe('outputAliases', () => {
  const sorted = (query: QueryNode): string[] => {
    const select = userSelect(query);
    return select === undefined ? [] : [...outputAliases(select)].sort();
  };

  it('reads structured record-form aliases (and ignores bare-string references)', () => {
    const query = structuredQueryToNode({
      select: ['Service', { as: { Throughput: 'count()' } }, { as: { Mean: 'avg(d)' } }],
      from: 'spans',
    });
    expect(sorted(query)).toEqual(['Mean', 'Throughput']);
  });

  it('treats a structured string item with an embedded AS as unnamed (record-form is the idiom)', () => {
    const query = structuredQueryToNode({ select: ['count() AS Throughput'], from: 'spans' });
    expect(sorted(query)).toEqual([]);
  });

  it('reads raw top-level AS aliases', () => {
    expect(sorted(parsed('SELECT count() AS Throughput, avg(d) AS Mean FROM t'))).toEqual([
      'Mean',
      'Throughput',
    ]);
  });

  it('ignores un-aliased raw projections', () => {
    expect(sorted(parsed('SELECT count(), Service FROM t'))).toEqual([]);
  });

  it('does not descend into a raw subquery (its aliases are out of scope)', () => {
    expect(sorted(parsed('SELECT s.x AS Outer FROM (SELECT count() AS Inner FROM t) s'))).toEqual([
      'Outer',
    ]);
  });

  it('agrees between structured and raw for the equivalent query', () => {
    const structured = structuredQueryToNode({
      select: [{ as: { Throughput: 'count()' } }],
      from: 'spans',
    });
    const raw = parsed('SELECT count() AS Throughput FROM spans');
    expect(sorted(structured)).toEqual(sorted(raw));
  });

  it('returns an empty set for unparseable raw SQL', () => {
    expect(sorted(parsed('not sql ;;;'))).toEqual([]);
  });
});

describe('selectsDynamicColumns', () => {
  const dyn = (sql: string) => selectsDynamicColumns(parsed(sql), testDialect);

  it('is false for plain references, aggregates, count(*), and multiplication', () => {
    expect(dyn('SELECT ServiceName, count() FROM t GROUP BY ServiceName')).toBe(false);
    expect(dyn('SELECT count(*) FROM t')).toBe(false);
    expect(dyn('SELECT a * b AS x FROM t')).toBe(false);
  });

  it('is true for a projection star, a qualified star, or a star among other items', () => {
    expect(dyn('SELECT * FROM t')).toBe(true);
    expect(dyn('SELECT t.* FROM t')).toBe(true);
    expect(dyn('SELECT *, x FROM t')).toBe(true);
  });

  it('is true for star modifiers (EXCEPT / APPLY)', () => {
    expect(dyn('SELECT * EXCEPT (a) FROM t')).toBe(true);
    expect(dyn('SELECT * APPLY(sum) FROM t')).toBe(true);
  });

  it('is true for a COLUMNS matcher, even nested inside an aggregate', () => {
    expect(dyn("SELECT COLUMNS('re') FROM t")).toBe(true);
    expect(dyn("SELECT sum(COLUMNS('re')) FROM t")).toBe(true);
  });

  it('is true for a star inside a subquery (out-of-scope expansion still counts)', () => {
    expect(dyn('SELECT a FROM t WHERE id IN (SELECT * FROM u)')).toBe(true);
  });

  it('does not treat a `*` inside a string literal as dynamic', () => {
    expect(dyn("SELECT a FROM t WHERE s = '*'")).toBe(false);
  });

  it('reads structured queries: plain refs are static, a `*` select is dynamic', () => {
    expect(
      selectsDynamicColumns(
        structuredQueryToNode({
          select: ['ServiceName', { as: { T: 'count()' } }],
          from: 'spans',
          group_by: 'ServiceName',
        }),
        testDialect,
      ),
    ).toBe(false);
    expect(
      selectsDynamicColumns(structuredQueryToNode({ select: ['*'], from: 'spans' }), testDialect),
    ).toBe(true);
  });

  it('treats a query with no `*`/COLUMNS token as static, even if unparseable', () => {
    // Dynamic expansion requires a `*` or COLUMNS token; absent both, the query
    // provably selects no columns dynamically (and an unparseable query is kept
    // verbatim by reachability anyway).
    expect(dyn('this is not sql ;;;')).toBe(false);
  });

  it('fails safe (true) when a `*`-bearing query cannot be parsed', () => {
    expect(dyn('SELECT * FROM (')).toBe(true);
  });

  it('treats an omitted or empty structured select as dynamic (it lowers to SELECT *)', () => {
    // structuredQueryToNode emits `SELECT *` for an omitted/empty select, so the
    // gate must report dynamic even though the body JSON carries no `*` token.
    expect(
      selectsDynamicColumns(structuredQueryToNode({ from: 'spans', group_by: 'A' }), testDialect),
    ).toBe(true);
    expect(
      selectsDynamicColumns(structuredQueryToNode({ select: [], from: 'spans' }), testDialect),
    ).toBe(true);
  });

  it('is NOT dynamic for untuple — it reads only its named argument, which the scan keeps', () => {
    expect(dyn('SELECT untuple(x) FROM t')).toBe(false);
    expect(
      selectsDynamicColumns(
        structuredQueryToNode({ select: [{ as: { u: 'untuple(x)' } }], from: 'spans' }),
        testDialect,
      ),
    ).toBe(false);
  });

  it('does not throw on a non-JSON-serializable (BigInt) structured param — fails safe', () => {
    // The prefilter JSON.stringify's the body, which embeds param values; a
    // BigInt must not crash the gate (and the query is static: no star/COLUMNS).
    const query = structuredQueryToNode({
      select: ['Model'],
      from: 'spans',
      where: { sql: 'n = {n:UInt64}', parameters: { n: 9007199254740993n } },
    });
    expect(() => selectsDynamicColumns(query, testDialect)).not.toThrow();
    expect(selectsDynamicColumns(query, testDialect)).toBe(false);
  });

  it('masks a nested level — its `*` expands in its own scope, not this one', () => {
    expect(
      selectsDynamicColumns(
        structuredQueryToNode({
          select: [{ as: { total: 'count()' } }],
          from: level('SELECT * FROM anywhere'),
        }),
        testDialect,
      ),
    ).toBe(false);
  });

  it("stays dynamic for the caller's own `*` over a nested level", () => {
    expect(
      selectsDynamicColumns(
        structuredQueryToNode({ select: ['*'], from: level('SELECT 1 AS x') }),
        testDialect,
      ),
    ).toBe(true);
  });
});

// Reference sets for opaque SQL leaves are memoized by resolved SQL text,
// because pruning re-walks a view's `WITH` entries on every compile. These pin
// that the memo is keyed finely enough: reachability must still be a function
// of the root, not of whatever was pruned before it.
describe('findReachableExpressions caching', () => {
  const entries: CommonExpressionEntry[] = [
    { name: 'spans', body: parsed('SELECT * FROM otel_traces') },
    { name: 'logs', body: parsed('SELECT * FROM otel_logs') },
    { name: 'derived', body: parsed('SELECT * FROM spans') },
  ];

  it('is stable across repeated calls with the same root', () => {
    const root = parsed('SELECT * FROM derived');
    expect(kept(root, entries)).toEqual(['derived', 'spans']);
    expect(kept(root, entries)).toEqual(['derived', 'spans']);
  });

  it('resolves different roots independently over shared entry bodies', () => {
    expect(kept(parsed('SELECT * FROM logs'), entries)).toEqual(['logs']);
    expect(kept(parsed('SELECT * FROM derived'), entries)).toEqual(['derived', 'spans']);
    expect(kept(parsed('SELECT * FROM logs'), entries)).toEqual(['logs']);
  });

  it('keys on the resolved SQL, so identifier params that change the text re-resolve', () => {
    const root = (table: string): QueryNode =>
      q.uncached.syntax.statement({
        sql: 'SELECT * FROM {t:Identifier}',
        parameters: { t: table },
      });
    expect(kept(root('spans'), entries)).toEqual(['spans']);
    expect(kept(root('logs'), entries)).toEqual(['logs']);
    expect(kept(root('spans'), entries)).toEqual(['spans']);
  });

  it('keeps every entry when a root cannot be analysed, on the repeat call too', () => {
    // A referenced `{t:Identifier}` with no bound value is unresolvable, so
    // pruning must degrade to keep-all — and must not cache its way out of it.
    const root = q.uncached.syntax.statement('SELECT * FROM {t:Identifier}');
    expect(kept(root, entries)).toEqual(['derived', 'logs', 'spans']);
    expect(kept(root, entries)).toEqual(['derived', 'logs', 'spans']);
  });
});
