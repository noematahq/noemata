import { describe, expect, it } from 'vitest';
import { ASTRegionDisposedError } from '@noemata/sql/ast/ast_errors.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import {
  q,
  type QueryBuilder,
  type QueryNode,
  type RenderedQuery,
} from '@noemata/sql/query_node.ts';
import { composeStatementAST } from './compose_statement.ts';
import { clickhouseDialect } from './dialect.ts';
import { LoweringError } from './lowering_error.ts';
import { printAST } from './print_ast.ts';
import { renderQueryExpressionNode, renderQueryNode } from './render_query_node.ts';

/** The text and the bound values of a render. */
function text({ sql, parameters }: RenderedQuery): Pick<RenderedQuery, 'sql' | 'parameters'> {
  return { sql, parameters };
}

describe('the composition of a statement', () => {
  const options = (region: ASTRegion, interning: QueryInterningTable) => ({
    region,
    levels: false,
    parameters: undefined,
    interning,
  });
  /** A statement whose placeholder without a value has the name of the position that the value takes first. */
  const colliding = () =>
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.param('x', 1, 'int64')),
        q.uncached.selectItem(q.uncached.placeholder('qp0', 'string')),
      ],
    });

  it('leaves one statement in a region that held nothing when it composes a second time for a name', () => {
    using region = ASTRegion.create(false);
    using composed = composeStatementAST(colliding(), options(region, q.process), 'named');
    const alone = { live: region.live(0), indexes: region.indexCount };
    // A region that holds another statement is not reset: the caller still reads that statement.
    using shared = ASTRegion.create(false);
    using first = composeStatementAST(q.uncached.ident('a'), options(shared, q.process), 'named');
    using second = composeStatementAST(colliding(), options(shared, q.process), 'named');
    // An executed statement gives the placeholder a hole and composes once: a fragment and its root binding.
    using executedRegion = ASTRegion.create(false);
    using executed = clickhouseDialect.ast(colliding(), options(executedRegion, q.process));
    expect({
      sql: printAST(composed.statement, { pretty: false }).sql,
      alone,
      shared: {
        first: [first.statement.root.stale, printAST(first.statement, { pretty: false }).sql],
        second: printAST(second.statement, { pretty: false }).sql,
        live: shared.live(0),
      },
      executed: {
        sql: printAST(executed.statement, { pretty: false }).sql,
        live: executedRegion.live(0),
      },
    }).toEqual({
      sql: 'SELECT {qp1:Int64}, {qp0:String}',
      alone: { live: 1, indexes: 1 },
      shared: { first: [false, 'a'], second: 'SELECT {qp1:Int64}, {qp0:String}', live: 3 },
      executed: { sql: 'SELECT {qp0:Int64}, {qp1:String}', live: 2 },
    });
  });

  it('writes one copy of an uncached leaf for each of its occurrences into the region of the statement', () => {
    using store = q.table();
    const statement = (b: QueryBuilder) => {
      const leaf = b.syntax.expression('ast_compose_copies + 1');
      return b.select({
        items: [b.selectItem(leaf)],
        from: b.ident('t'),
        where: b.binary(leaf, { equal: {} }, b.number(1)),
      });
    };
    const compose = (b: QueryBuilder, interning: QueryInterningTable) => {
      using region = ASTRegion.create(false);
      using composed = clickhouseDialect.ast(statement(b), options(region, interning));
      return {
        sql: printAST(composed.statement, { pretty: false }).sql,
        hash: composed.statement.root.hash,
        fragments: region.live(0),
        words: region.writePoint,
      };
    };
    const uncached = compose(q.uncached, q.process);
    const interned = compose(store.cached, store);
    expect({ uncached, interned }).toEqual({
      // The statement, and a copy of the fragment on the syntax instance for each occurrence.
      uncached: { ...interned, fragments: 3, words: 108 },
      // The statement, and a closed node written before its copy into the table.
      interned: {
        sql: 'SELECT ast_compose_copies + 1 FROM t WHERE ast_compose_copies + 1 = 1',
        hash: uncached.hash,
        fragments: 2,
        words: 70,
      },
    });
  });

  it('counts a statement as open on the tables it references until it is disposed, and throws for a read after the table was disposed', () => {
    const store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    const statement = b.select({
      items: [b.selectItem(b.syntax.expression('lower(a)'))],
      from: b.ident('t'),
    });
    const counts: number[] = [store.openStatements];
    {
      using closed = clickhouseDialect.ast(statement, options(region, store));
      counts.push(
        store.openStatements,
        closed.statement.regions.filter((kept) => kept === store.astRegion).length,
      );
    }
    counts.push(store.openStatements);
    const open = clickhouseDialect.ast(statement, options(region, store));
    counts.push(store.openStatements);
    // The disposal does not wait for the open statement.
    store[Symbol.dispose]();
    expect(counts).toEqual([0, 1, 1, 0, 1]);
    expect(() => printAST(open.statement, { pretty: false })).toThrow(ASTRegionDisposedError);
    open[Symbol.dispose]();
  });

  it('drops the fragments that a failed composition wrote into a kept region', () => {
    const store = q.table();
    const u = q.uncached;
    // The item's text leaf copies the fragment of its syntax into the statement's region before the
    // `ESCAPE` clause, which ClickHouse cannot express, fails the composition.
    const failing = u.select({
      items: [u.selectItem(u.syntax.expression('lower(failed_composition)'))],
      from: u.ident('t'),
      where: u.like(u.ident('a'), u.syntax.expression("'b'"), {
        escape: u.syntax.expression("'\\\\'"),
      }),
    });
    const region = store.astWriter.region;
    const live = (): number => {
      let count = 0;
      for (let chunk = 0; chunk < region.indexCount; chunk++) {
        count += region.live(chunk);
      }
      return count;
    };
    const fail = (): number => {
      expect(() => clickhouseDialect.ast(failing, options(region, store))).toThrow(LoweringError);
      return live();
    };
    const first = fail();
    expect({ second: fail(), open: store.openStatements }).toEqual({ second: first, open: 0 });
  });

  it('lists the fragments it writes into its region, and opens the statement again after its disposal', () => {
    const store = q.table();
    const b = store.cached;
    const statement = b.select({
      items: [b.selectItem(b.syntax.expression('lower(a)')), b.selectItem(b.ident('b'))],
      from: b.ident('t'),
      where: b.binary(b.ident('c'), { equal: {} }, b.placeholder('c', 'string')),
    });
    using kept = ASTRegion.create(true);
    using plain = ASTRegion.create(false);
    const composed = clickhouseDialect.ast(statement, options(kept, store));
    const live = kept.live(0);
    composed[Symbol.dispose]();
    const closed = store.openStatements;
    const open = composed.reopen();
    const reopened = store.openStatements;
    open[Symbol.dispose]();
    const after = store.openStatements;
    for (const fragment of composed.written) {
      kept.drop(fragment);
    }
    using execution = clickhouseDialect.ast(statement, options(plain, store));
    expect({
      written: composed.written.length,
      live,
      rootWritten: composed.written.includes(composed.statement.root),
      counts: [closed, reopened, after],
      dropped: kept.live(0),
      plain: execution.written.length,
    }).toEqual({
      // The statement and its root binding; the closed nodes keep their fragments in the store.
      written: 2,
      live: 2,
      rootWritten: true,
      counts: [0, 1, 0],
      dropped: 0,
      // Run regions list fragments so the table can copy a kept statement.
      plain: 2,
    });
  });
});

describe('the mapping from query nodes to fragments', () => {
  it('renames the placeholders of text that does not parse to the names of their positions and of their level', () => {
    const u = q.uncached;
    const scope = { parameters: { suffix: '_1', names: ['limit'] } };
    const leaf = u.syntax.expression({
      sql: 'a + {n:Int64} +',
      parameters: { n: 1 },
    });
    const scoped = u.syntax.expression('b > {limit:Int64} AND');
    const statement = u.select({
      items: [u.selectItem(u.ident('a'))],
      from: u.aliasedRelation(
        u.select({
          context: scope,
          items: [u.selectItem(leaf), u.selectItem(u.param('n', 2, 'int64'))],
          where: scoped,
        }),
        u.unqualifiedIdentifier('s'),
      ),
    });
    // The value of the leaf takes a position, and its placeholder in the text is renamed to
    // the position's name. A name without a value takes the name its level's scope gives it.
    expect(renderQueryNode(statement, { levels: true })).toEqual({
      sql: 'SELECT a FROM (SELECT a + {qp0:Int64} +, {qp1:Int64} WHERE b > {limit_1:Int64} AND) AS s',
      parameters: { qp0: 1, qp1: 2 },
      placeholders: [
        { name: 'qp0', type: 'Int64', start: 26, end: 37 },
        { name: 'qp1', type: 'Int64', start: 41, end: 52 },
        { name: 'limit_1', type: 'Int64', start: 63, end: 78 },
      ],
      levels: [{ offset: 15, kind: 'select', context: {} }],
    });
  });

  it('binds the values of a leaf to placeholders in text that the parser keeps as written', () => {
    const u = q.uncached;
    const scope = { parameters: { suffix: '_1', names: ['limit'] } };
    // The parser keeps an `EXPLAIN` in parentheses and a `SETTINGS` argument as text inside the tree.
    const opaque = u.syntax.statement({
      sql: 'SELECT a FROM (EXPLAIN SELECT {n:Int64}, {limit:Int64}) WHERE b > {n:Int64}',
      parameters: { n: 1 },
    });
    const settings = u.syntax.expression({
      sql: 'f(x, SETTINGS max_threads = {threads:UInt64}) + {threads:UInt64}',
      parameters: { threads: 4 },
    });
    const statement = u.select({
      items: [u.selectItem(settings)],
      from: u.aliasedRelation(
        u.select({ context: scope, items: [u.selectItem(u.ident('a'))], from: opaque }),
        u.unqualifiedIdentifier('s'),
      ),
    });
    // A name takes one position in the records and in the text that the parser kept.
    expect(text(renderQueryNode(statement, undefined))).toEqual({
      sql: 'SELECT f(x, SETTINGS max_threads = {qp0:UInt64}) + {qp0:UInt64} FROM (SELECT a FROM (SELECT a FROM (EXPLAIN SELECT {qp1:Int64}, {limit_1:Int64}) WHERE b > {qp1:Int64})) AS s',
      parameters: { qp0: 4, qp1: 1 },
    });
  });

  it('keeps the values of text that the lexer cannot read under the names of its leaf', () => {
    const u = q.uncached;
    // The lexer reads no token after the unterminated string, so it finds no placeholder.
    const unread = u.syntax.expression({
      sql: "a = {n:Int64} AND b = 'open",
      parameters: { n: 1 },
    });
    const statement = u.select({
      items: [u.selectItem(u.param('n', 2, 'int64'))],
      where: unread,
    });
    expect({
      mapping: text(renderQueryNode(statement, undefined)),
      beside: text(renderQueryNode(statement, { parameters: { n: 3 } })),
    }).toEqual({
      // The tree parameter of the same name takes a position, so the text reads the value of its leaf.
      mapping: {
        sql: "SELECT {qp0:Int64} WHERE a = {n:Int64} AND b = 'open",
        parameters: { qp0: 2, n: 1 },
      },
      // A value beside the tree takes the name.
      beside: {
        sql: "SELECT {qp0:Int64} WHERE a = {n:Int64} AND b = 'open",
        parameters: { qp0: 2 },
      },
    });
  });

  it('leaves the name of a position to a placeholder that has no value in the tree', () => {
    const u = q.uncached;
    // Text of an earlier render: with its values on the leaf, without them, and in text that does not parse.
    const bound = u.syntax.expression({ sql: 'a = {qp0:String}', parameters: { qp0: 'bound' } });
    const unbound = u.syntax.expression('b = {qp0:String} AND c = {qp2:String}');
    const unparsed = u.syntax.expression('d = {qp1:String} AND');
    const statement = u.select({
      items: [
        u.selectItem(u.param('x', 1, 'int64')),
        u.selectItem(u.param('y', 2, 'int64')),
        u.selectItem(u.placeholder('qp3', 'string')),
      ],
      where: u.binary(bound, { and: {} }, unbound),
      having: unparsed,
    });
    expect({
      mapping: text(renderQueryNode(statement, undefined)),
      beside: text(renderQueryNode(statement, { parameters: { qp0: 'beside', qp4: 'beside' } })),
      // An operand takes the same positions.
      operand: renderQueryExpressionNode(
        u.binary(u.param('x', 1, 'int64'), { equal: {} }, u.placeholder('qp0', 'int64')),
      ),
    }).toEqual({
      mapping: {
        sql: 'SELECT {qp4:Int64}, {qp5:Int64}, {qp3:String} WHERE a = {qp6:String} AND (b = {qp0:String} AND c = {qp2:String}) HAVING d = {qp1:String} AND',
        parameters: { qp4: 1, qp5: 2, qp6: 'bound' },
      },
      beside: {
        sql: 'SELECT {qp5:Int64}, {qp6:Int64}, {qp3:String} WHERE a = {qp7:String} AND (b = {qp0:String} AND c = {qp2:String}) HAVING d = {qp1:String} AND',
        parameters: { qp5: 1, qp6: 2, qp7: 'bound' },
      },
      operand: { sql: '{qp1:Int64} = {qp0:Int64}', parameters: { qp1: 1 } },
    });
  });
});

describe('literal slot values', () => {
  const u = q.uncached;
  const options = (region: ASTRegion, interning: QueryInterningTable) => ({
    region,
    levels: false,
    parameters: undefined,
    interning,
  });
  /** The structural hash, the positions and the printed text of `node`. */
  function composed(node: QueryNode, interning: QueryInterningTable = q.process) {
    using region = ASTRegion.create(false);
    using statement = clickhouseDialect.ast(node, options(region, interning));
    return {
      hash: statement.statement.root.hash,
      positions: statement.statement.parameters,
      sql: printAST(statement.statement, { pretty: false }).sql,
    };
  }
  /** Whether `nodes` compose to one structural hash, and their positions and texts. */
  function forms(nodes: readonly QueryNode[]) {
    const all = nodes.map((node) => composed(node));
    return {
      sameHash: all.every(({ hash }) => hash === all[0]!.hash),
      positions: all.map(({ positions }) => positions),
      sql: all.map(({ sql }) => sql),
    };
  }
  const fromSpans = (items: QueryNode[]) =>
    u.select({ items: items.map((item) => u.selectItem(item as never)), from: u.ident('spans') });

  it('takes a position for the literal of a composition argument, an inline invocation and a root invocation', () => {
    // An expression template composes over its body fragment.
    const above = q.template({ value: 'expression', bound: 'number' }, ({ value, bound }, tq) =>
      tq.binary(value, { greater_than: {} }, bound),
    );
    // A select item template has an identifier slot, so it composes inline.
    const bounded = q.template(
      'select_item',
      { alias: 'unqualified_identifier', bound: 'number', label: 'string' },
      ({ alias, bound, label }, tq) =>
        tq.aliasedSelectItem(
          tq.selectItem(
            tq.case({
              branches: [{ when: tq.ident('ok'), then: tq.cast(bound, 'float64') }],
              else: label,
            }),
          ),
          alias,
        ),
    );
    // A statement template is the root of the statement.
    const filtered = q.template('statement', { bound: 'number', held: 'bool' }, (slots, tq) =>
      tq.select({
        items: [tq.selectStar()],
        from: tq.ident('spans'),
        where: tq.binary(
          tq.binary(tq.ident('duration'), { greater_than: {} }, slots.bound),
          { and: {} },
          tq.binary(tq.ident('held'), { equal: {} }, slots.held),
        ),
      }),
    );
    expect({
      argument: forms(
        [250, 1500].map((bound) =>
          fromSpans([above.bind({ value: u.ident('duration'), bound: u.number(bound) })]),
        ),
      ),
      inline: forms(
        [
          [0.5, 'p50'],
          [0.99, 'p99'],
        ].map(([bound, label]) =>
          u.select({
            items: [
              bounded.bind({
                alias: u.unqualifiedIdentifier('quantile'),
                bound: u.number(bound as number),
                label: u.string(label as string),
              }),
            ],
            from: u.ident('spans'),
          }),
        ),
      ),
      root: forms(
        [
          [250, true],
          [1500, false],
        ].map(([bound, held]) =>
          filtered.bind({ bound: u.number(bound as number), held: u.bool(held as boolean) }),
        ),
      ),
    }).toEqual({
      argument: {
        sameHash: true,
        positions: [['250'], ['1500']],
        sql: ['SELECT duration > 250 FROM spans', 'SELECT duration > 1500 FROM spans'],
      },
      inline: {
        sameHash: true,
        positions: [
          ['0.5', 'p50'],
          ['0.99', 'p99'],
        ],
        sql: [
          "SELECT CASE WHEN ok THEN CAST(0.5 AS Float64) ELSE 'p50' END AS quantile FROM spans",
          "SELECT CASE WHEN ok THEN CAST(0.99 AS Float64) ELSE 'p99' END AS quantile FROM spans",
        ],
      },
      root: {
        sameHash: true,
        positions: [
          ['250', true],
          ['1500', false],
        ],
        sql: [
          'SELECT * FROM spans WHERE duration > 250 AND held = true',
          'SELECT * FROM spans WHERE duration > 1500 AND held = false',
        ],
      },
    });
  });

  it('takes a position for a literal slot value in a row count and in a select item, which compose as expressions', () => {
    const page = q.template('statement', { rows: 'number' }, ({ rows }, tq) =>
      tq.select({ items: [tq.selectStar()], from: tq.ident('spans'), fetch: { count: rows } }),
    );
    const item = q.template('statement', { value: 'number' }, ({ value }, tq) =>
      tq.select({ items: [value as never], from: tq.ident('spans') }),
    );
    expect({
      rows: forms([10, 20].map((rows) => page.bind({ rows: u.number(rows) }))),
      item: forms([10, 20].map((value) => item.bind({ value: u.number(value) }))),
      // A render prints the tree and reads the slot value as its literal.
      rendered: text(renderQueryNode(item.bind({ value: u.number(10) }), undefined)),
    }).toEqual({
      rows: {
        sameHash: true,
        positions: [['10'], ['20']],
        sql: ['SELECT * FROM spans LIMIT 10', 'SELECT * FROM spans LIMIT 20'],
      },
      item: {
        sameHash: true,
        positions: [['10'], ['20']],
        sql: ['SELECT 10 FROM spans', 'SELECT 20 FROM spans'],
      },
      rendered: { sql: 'SELECT 10 FROM spans', parameters: undefined },
    });
  });

  it('composes a literal in a slot of an expression kind, or one that does not bind, as a literal', () => {
    const above = q.template({ value: 'expression', bound: 'expression' }, ({ value, bound }, tq) =>
      tq.binary(value, { greater_than: {} }, bound),
    );
    const threshold = q.template({ value: 'expression', bound: 'number' }, ({ value, bound }, tq) =>
      tq.binary(value, { greater_than: {} }, bound),
    );
    expect({
      expression: forms(
        [250, 1500].map((bound) =>
          fromSpans([above.bind({ value: u.ident('duration'), bound: u.number(bound) })]),
        ),
      ),
      inf: forms(
        ['inf', '0x10'].map((bound) =>
          fromSpans([threshold.bind({ value: u.ident('delta'), bound: u.number(bound) })]),
        ),
      ),
    }).toEqual({
      expression: {
        sameHash: false,
        positions: [[], []],
        sql: ['SELECT duration > 250 FROM spans', 'SELECT duration > 1500 FROM spans'],
      },
      inf: {
        sameHash: false,
        positions: [[], []],
        sql: ['SELECT delta > inf FROM spans', 'SELECT delta > 0x10 FROM spans'],
      },
    });
  });

  it('takes a position for a negative, fractional, exponent or large number, and prints it as its literal prints', () => {
    const below = q.template({ value: 'expression', bound: 'number' }, ({ value, bound }, tq) =>
      tq.binary(
        tq.binary(value, { subtract: {} }, bound),
        { less_than: {} },
        tq.unary({ minus: {} }, bound),
      ),
    );
    const bounds = [-1, -0.25, -1e-7, 2.5e21, 9007199254740992];
    const literal = (bound: number) =>
      fromSpans([
        u.binary(
          u.binary(u.ident('delta'), { subtract: {} }, u.number(bound)),
          { less_than: {} },
          u.unary({ minus: {} }, u.number(bound)),
        ),
      ]);
    const bound = forms(
      bounds.map((value) =>
        fromSpans([below.bind({ value: u.ident('delta'), bound: u.number(value) })]),
      ),
    );
    expect(bound).toEqual({
      sameHash: true,
      positions: bounds.map((value) => [String(value)]),
      sql: bounds.map((value) => composed(literal(value)).sql),
    });
    expect(bound.sql[0]).toBe('SELECT delta - -1 < -(-1) FROM spans');
  });

  it('takes a position for a string with quotes and for a boolean', () => {
    const labelled = q.template({ label: 'string', held: 'bool' }, ({ label, held }, tq) =>
      tq.binary(tq.binary(tq.ident('label'), { equal: {} }, label), { and: {} }, held),
    );
    expect(
      forms(
        [
          ["it's", true],
          ['"-1"', false],
        ].map(([label, held]) =>
          fromSpans([
            labelled.bind({ label: u.string(label as string), held: u.bool(held as boolean) }),
          ]),
        ),
      ),
    ).toEqual({
      sameHash: true,
      positions: [
        ["it's", true],
        ['"-1"', false],
      ],
      sql: [
        "SELECT label = 'it\\'s' AND true FROM spans",
        'SELECT label = \'"-1"\' AND false FROM spans',
      ],
    });
  });

  it('takes a position for the literal operand of a macro at every interning level', () => {
    using store = q.table();
    // A macro node binds its operands as the slot values of its expansion, whose offset is a number slot.
    const sliced = (build: QueryBuilder) =>
      build.call('length', [build.listSlice(build.ident('history'), 2)]);
    const uncached = sliced(u);
    const stored = sliced(store.cached);
    const constant = sliced(q.cached);
    const forms = [
      ['uncached', uncached, q.process],
      ['store', stored, store],
      ['process', constant, q.process],
    ] as const;
    const outcome = Object.fromEntries(
      forms.map(([name, node, interning]) => {
        const { positions, sql } = composed(node, interning);
        // A closed node above a value with a position keeps no fragment.
        return [name, { positions, sql, kept: node.keptAST('clickhouse') !== undefined }];
      }),
    );
    expect(outcome).toEqual({
      uncached: { positions: ['2'], sql: 'length(arraySlice(history, 2))', kept: false },
      store: { positions: ['2'], sql: 'length(arraySlice(history, 2))', kept: false },
      process: { positions: ['2'], sql: 'length(arraySlice(history, 2))', kept: false },
    });
  });
});
