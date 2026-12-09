import { describe, expect, it } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import { ASTStaleFragmentError } from '@noemata/sql/ast/ast_errors.ts';
import { ASTReader } from '@noemata/sql/ast/ast_reader.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import {
  AST_COMPOSITION,
  AST_COMPOSITION_FIELDS,
  AST_LIST_KIND,
  AST_MAX_FIELDS,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_RECORD,
  AST_REFERENCE,
  AST_REFERENCE_FIELDS,
  astKind,
  astPayload,
} from '@noemata/sql/ast/ast_words.ts';
import type { ComposedStatement, StatementASTOptions } from '@noemata/sql/composed_statement.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import {
  q,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryGroupingElementNode,
  type QueryNode,
  type QueryRenderContext,
  type QueryRenderOptions,
  type QuerySortNode,
  type RenderedQuery,
} from '@noemata/sql/query_node.ts';
import type { QueryTemplate } from '@noemata/sql/query_template.ts';
import type { SlotBinding, SlotTypes } from '@noemata/sql/query_template_slot.ts';
import { entriesKeepingAST, releasedKeptAST } from '@noemata/sql/testing/kept_ast_entries.ts';
import { AST_TAG, CALL } from '../../artifacts/ast_tags.ts';
import { composeExpressionAST } from './compose_statement.ts';
import { clickhouseDialect } from './dialect.ts';
import { macroExpansion } from './expand_macro.ts';
import { printAST } from './print_ast.ts';
import { renderQueryExpressionNode, renderQueryNode } from './render_query_node.ts';

const LINE = { pretty: false };

/** The options of a statement composed into `region` for nodes of the chain of `interning`. */
function options(region: ASTRegion, interning: QueryInterningTable): StatementASTOptions {
  return { region, levels: false, parameters: undefined, interning };
}

/** What a render returns, or the message it throws. */
function rendered(node: QueryNode, renderOptions: QueryRenderOptions): unknown {
  try {
    return renderQueryNode(node, renderOptions);
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
}

/** A closed expression whose records take more words than a reference record. */
function closedCase(b: QueryBuilder): QueryNode {
  return b.case({
    branches: [
      { when: b.binary(b.ident('a'), { greater_than: {} }, b.number(1)), then: b.string('high') },
      { when: b.binary(b.ident('a'), { less_than: {} }, b.number(0)), then: b.string('low') },
    ],
    else: b.call('toString', [b.ident('a')]),
  });
}

/**
 * Statements whose parts keep fragments when `b` interns them: chains of
 * `and` and `or`, set operations, a join over derived tables without an
 * alias, windowed calls, a level whose scope renames placeholders, and text
 * that does not parse.
 */
function statements(b: QueryBuilder): Record<string, QueryNode> {
  const [a, c, d] = [b.ident('a'), b.ident('c'), b.ident('d')];
  const t = b.ident('t');
  const name = (text: string) => b.unqualifiedIdentifier(text);
  const select = (item: QueryNode, from: QueryNode = t) =>
    b.select({ items: [b.selectItem(item as never)], from: from as never });
  const closedAnd = b.binary(
    b.binary(a, { equal: {} }, b.number(1)),
    { and: {} },
    b.binary(c, { equal: {} }, b.number(2)),
  );
  const closedUnion = b.setOperation({
    operator: { union: {} },
    quantifier: { all: {} },
    left: select(a),
    right: select(c),
  });
  const window = b.windowSpecification({
    partition_by: [a],
    order_by: [b.sort(c, { direction: { desc: {} } })],
  });
  const scoped = b.select({
    items: [
      b.selectItem(b.syntax.expression('x = {_n:String}')),
      b.selectItem(b.syntax.expression({ sql: 'y > {low:Int64}', parameters: { low: 3 } })),
      b.selectItem(b.syntax.expression('a + {_n:String} +')),
      b.selectItem(closedCase(b) as never),
    ],
    // A subquery level reads the scope of the level around it.
    from: b.select({
      items: [b.selectStar()],
      from: t,
      where: b.syntax.expression('ts >= {_window_start:Int64} AND ts < {_window_end:Int64}'),
    }),
    context: { parameters: { suffix: '_1', names: ['_window_start', '_n'] } },
  });
  return {
    andOr: b.select({
      items: [b.selectItem(a)],
      from: t,
      where: b.binary(
        b.binary(
          closedAnd,
          { and: {} },
          b.binary(d, { equal: {} }, q.uncached.param(undefined, 3, 'int64')),
        ),
        { and: {} },
        b.binary(b.syntax.expression('x OR y'), { or: {} }, b.binary(closedAnd, { or: {} }, d)),
      ),
      having: b.binary(b.syntax.expression('p AND q'), { and: {} }, closedAnd),
    }),
    setOperations: b.setOperation({
      operator: { except: {} },
      left: b.setOperation({
        operator: { union: {} },
        left: closedUnion,
        right: select(q.uncached.param(undefined, 'x', 'string')),
      }),
      right: b.setOperation({
        operator: { intersect: {} },
        left: b.syntax.statement('SELECT 1 UNION ALL SELECT 2') as never,
        right: closedUnion,
      }),
    }),
    textSetOperation: b.setOperation({
      operator: { union: {} },
      left: b.syntax.statement('SELECT 1 UNION ALL SELECT 2') as never,
      right: select(d),
    }),
    join: b.select({
      items: [b.selectStar()],
      from: b.join({
        inner: {
          left: select(a),
          right: b.join({ cross: { left: closedUnion, right: b.aliasedRelation(t, name('u')) } }),
          condition: {
            on: b.binary(closedAnd, { and: {} }, q.uncached.param(undefined, 1, 'int64')),
          },
        },
      }),
    }),
    windows: b.select({
      items: [
        b.selectItem(b.over(b.binary(a, { add: {} }, c), window)),
        b.selectItem(b.over(b.syntax.expression('sum(a)'), window)),
        b.selectItem(b.over(b.aggregate('max', { expressions: [closedCase(b) as never] }), window)),
      ],
      from: t,
    }),
    scoped: b.select({
      items: [b.selectItem(b.syntax.expression('{_window_start:Int64} + {_n:String}'))],
      from: scoped,
    }),
    unparsed: b.select({
      items: [
        b.selectItem(b.binary(b.syntax.expression('a +'), { add: {} }, c)),
        b.selectItem(
          b.syntax.expression({ sql: 'f({v:Int64}, {w:Int64}) +', parameters: { v: 1 } }),
        ),
      ],
      from: b.syntax.relation('t FINAL SAMPLE'),
      where: b.syntax.expression({ sql: '{w:Int64} = {v:Int64}', parameters: { v: 2, w: 3 } }),
    }),
    unparsedStatement: b.syntax.statement('SELECT {n:Int64} FROM'),
    refused: b.select({
      items: [b.selectItem(a)],
      from: b.join({
        cross: { left: b.syntax.relation('(SELECT 1) FINAL'), right: closedUnion },
      }),
    }),
  };
}

describe('kept fragments', () => {
  it('writes nodes of another chain into the statement and keeps them in their own table only', () => {
    using first = q.table();
    using second = q.table();
    const b = first.cached;
    const statement = b.select({
      items: [b.selectItem(closedCase(b) as never), b.selectItem(b.syntax.expression('lower(b)'))],
      from: b.ident('t'),
      where: b.binary(b.syntax.expression('c > 1'), { and: {} }, b.ident('d')),
    });
    const renders = [second, first, second, first].map((interning) => {
      const kept = second.astRegion?.writePoint ?? 0;
      return {
        sql: (rendered(statement, { interning }) as { sql: string }).sql,
        // A render that names the other chain writes nothing into that chain's kept region.
        writes: (second.astRegion?.writePoint ?? 0) !== kept,
      };
    });
    expect({
      texts: new Set(renders.map(({ sql }) => sql)).size,
      writes: renders.map(({ writes }) => writes),
      keeping: [entriesKeepingAST(first, 'clickhouse').length > 0, second.astRegion],
    }).toEqual({ texts: 1, writes: [false, false, false, false], keeping: [true, null] });
  });

  it('keeps one fragment on a closed interned node, which a statement references without a copy', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    const closed = closedCase(b);
    const statement = (build: QueryBuilder, expression: QueryNode) =>
      build.select({
        items: [
          build.selectItem(
            build.binary(
              expression as never,
              { concatenate: {} },
              q.uncached.param(undefined, 'x', 'string'),
            ),
          ),
        ],
        from: build.ident('t'),
      });
    const open = statement(b, closed);
    using first = clickhouseDialect.ast(open, options(region, store));
    const kept = closed.keptAST('clickhouse');
    using second = open.ast(clickhouseDialect, options(region, store));
    using inline = clickhouseDialect.ast(
      statement(q.uncached, closedCase(q.uncached)),
      options(region, q.process),
    );
    expect({
      kept: kept !== undefined && kept.region === store.astRegion,
      sameFragment: closed.keptAST('clickhouse') === kept,
      // The kept region of the process table follows when an earlier test file kept a fragment there.
      regions: [
        first.statement.regions.slice(2).every((listed) => listed === q.process.astRegion),
        inline.statement.regions.length,
      ],
      keptRegionListed: first.statement.regions[1] === store.astRegion,
      // The statement holds a reference record in place of the records of the node.
      shorter: first.statement.root.length < inline.statement.root.length,
      sameLength: first.statement.root.length === second.statement.root.length,
      // The hash is structural: a referenced subtree hashes as one written in the fragment.
      sameHash: first.statement.root.hashEquals(inline.statement.root),
      sql: [printAST(first.statement, LINE).sql, printAST(inline.statement, LINE).sql],
    }).toEqual({
      kept: true,
      sameFragment: true,
      regions: [true, 1],
      keptRegionListed: true,
      shorter: true,
      sameLength: true,
      sameHash: true,
      sql: Array.from(
        { length: 2 },
        () =>
          "SELECT CASE WHEN a > 1 THEN 'high' WHEN a < 0 THEN 'low' ELSE toString(a) END || {qp0:String} FROM t",
      ),
    });
  });

  it('binds one kept fragment of a text leaf to the values of each of its uses', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    const leaf = (low: number) =>
      b.syntax.expression({ sql: 'x > {low:Int64}', parameters: { low } });
    const [inner, outer] = [leaf(1), leaf(2)];
    const statement = b.select({
      items: [b.selectStar()],
      from: b.select({ items: [b.selectStar()], from: b.ident('t'), where: inner }),
      where: outer,
    });
    using composed = clickhouseDialect.ast(statement, options(region, store));
    const printed = printAST(composed.statement, LINE);
    expect({
      oneSyntax: inner.body.syntax === outer.body.syntax,
      kept: entriesKeepingAST(store, 'clickhouse').length,
      sql: printed.sql,
      parameters: printed.parameters,
      positions: composed.statement.parameters,
    }).toEqual({
      oneSyntax: true,
      kept: 1,
      sql: 'SELECT * FROM (SELECT * FROM t WHERE x > {qp0:Int64}) WHERE x > {qp1:Int64}',
      parameters: { qp0: 1, qp1: 2 },
      positions: [1, 2],
    });
  });

  it('binds one kept raw fragment of unparsed text to the names of each level that reads it', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    const leaf = (low: number) =>
      b.syntax.expression({ sql: 'x > {low:Int64} AND {_n:String} =', parameters: { low } });
    const [inner, outer] = [leaf(1), leaf(2)];
    const statement = b.select({
      items: [b.selectItem(outer)],
      from: b.aliasedRelation(
        b.select({
          items: [b.selectItem(inner)],
          from: b.ident('t'),
          context: { parameters: { suffix: '_2', names: ['_n'] } },
        }),
        b.unqualifiedIdentifier('s'),
      ),
      context: { parameters: { suffix: '_1', names: ['_n'] } },
    });
    using composed = clickhouseDialect.ast(statement, options(region, store));
    const printed = printAST(composed.statement, LINE);
    const kept = inner.body.syntax.keptAST('clickhouse');
    expect({
      oneSyntax: inner.body.syntax === outer.body.syntax,
      kept: entriesKeepingAST(store, 'clickhouse').length,
      // The kept record holds the text as written and the placeholders of that text.
      keptTree:
        kept === undefined
          ? undefined
          : printAST({ root: kept, regions: [kept.region], parameters: [] }, LINE),
      sql: printed.sql,
      parameters: printed.parameters,
      placeholders: printed.placeholders?.map(({ name }) => name),
      rendered: renderQueryNode(statement, { interning: q.process }).sql,
    }).toEqual({
      oneSyntax: true,
      kept: 1,
      keptTree: {
        sql: 'x > {low:Int64} AND {_n:String} =',
        parameters: {},
        positions: {},
        placeholders: [
          { name: 'low', type: 'Int64', start: 4, end: 15 },
          { name: '_n', type: 'String', start: 20, end: 31 },
        ],
      },
      // The executed statement binds each renamed name to a hole at its root.
      sql: 'SELECT x > {qp0:Int64} AND {qp2:String} = FROM (SELECT x > {qp1:Int64} AND {qp3:String} = FROM t) AS s',
      parameters: { qp0: 2, qp1: 1, qp2: undefined, qp3: undefined },
      placeholders: ['qp0', 'qp2', 'qp1', 'qp3'],
      rendered:
        'SELECT x > {qp0:Int64} AND {_n_1:String} = FROM (SELECT x > {qp1:Int64} AND {_n_2:String} = FROM t) AS s',
    });
  });

  it.each([{ levels: false }, { levels: true }])(
    'renders the same text whatever parts keep a fragment, with levels: $levels',
    ({ levels }) => {
      using store = q.table();
      const uncached = statements(q.uncached);
      const cached = statements(store.cached);
      const renderAll = (nodes: Record<string, QueryNode>, interning: QueryInterningTable) =>
        Object.fromEntries(
          Object.entries(nodes).map(([name, node]) => [
            name,
            rendered(node, { levels, interning, parameters: { _window_end: 9 } }),
          ]),
        );
      const expected = renderAll(uncached, q.process);
      const beforeKept = entriesKeepingAST(store, 'clickhouse').length;
      const first = renderAll(cached, store);
      const keeping = entriesKeepingAST(store, 'clickhouse');
      const second = renderAll(cached, store);
      const withoutTable = renderAll(cached, q.process);
      const mark = store.mark();
      mark.value([]);
      store.release(mark);
      const afterRelease = renderAll(cached, store);
      expect({
        beforeKept,
        keeps: keeping.length > 10,
        released: releasedKeptAST(store, 'clickhouse', keeping),
        first,
        second,
        withoutTable,
        afterRelease,
      }).toEqual({
        beforeKept: 0,
        keeps: true,
        released: { released: keeping.length, stillKeeping: 0 },
        first: expected,
        second: expected,
        withoutTable: expected,
        afterRelease: expected,
      });
      expect(expected).toMatchSnapshot();
    },
  );

  it('frees the chunk of a dropped fragment only after the statements open at the release are disposed', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    const closed = closedCase(b);
    // This text is unique among process-table entries retained after a store release.
    const leaf = b.syntax.expression('kept_x + 1');
    const statement = b.select({
      items: [b.selectItem(closed as never), b.selectItem(leaf)],
      from: b.ident('t'),
      where: b.binary(b.ident('a'), { equal: {} }, q.uncached.param(undefined, 1, 'int64')),
    });
    const sql =
      "SELECT CASE WHEN a > 1 THEN 'high' WHEN a < 0 THEN 'low' ELSE toString(a) END, kept_x + 1 FROM t WHERE a = {qp0:Int64}";
    const open: ComposedStatement = clickhouseDialect.ast(statement, options(region, store));
    const keptRegion = store.astRegion!;
    const generation = keptRegion.generation(0);
    const keeping = entriesKeepingAST(store, 'clickhouse');

    const mark = store.mark();
    mark.value([]);
    store.release(mark);
    const whileOpen = {
      released: releasedKeptAST(store, 'clickhouse', keeping),
      keeps: [closed.keptAST('clickhouse'), leaf.body.syntax.keptAST('clickhouse')],
      freed: keptRegion.generation(0) !== generation,
      // The open statement still reads the fragments that the release dropped.
      sql: printAST(open.statement, LINE).sql,
    };
    open[Symbol.dispose]();
    expect({
      whileOpen,
      freed: keptRegion.generation(0) !== generation,
      // The entries keep no fragment again, so a later render composes them into its own fragment.
      later: renderQueryNode(statement, { interning: store }).sql,
      keepsAgain: entriesKeepingAST(store, 'clickhouse').length,
    }).toEqual({
      whileOpen: {
        released: { released: keeping.length, stillKeeping: 0 },
        keeps: [undefined, undefined],
        freed: false,
        sql,
      },
      freed: true,
      later: sql,
      keepsAgain: 0,
    });
    expect(keeping.length).toBeGreaterThan(1);
    expect(() => printAST(open.statement, LINE)).toThrow(ASTStaleFragmentError);
  });
});

/**
 * The fragment that each composition record with arguments in the root
 * fragment of `statement` composes over, as the ID of its region and its
 * offset, in the order of the records. The walk reads the stored words and
 * follows no reference but the body of a binding in the region of the root.
 */
function composedBodies(statement: StatementAST): string[] {
  const reader = new ASTReader(statement.regions);
  const region = reader.regionIndex(statement.root.region.id);
  const bodies: string[] = [];
  const walk = (word: number): void => {
    const offset = astPayload(word);
    if (astKind(word) === AST_LIST_KIND) {
      for (let index = 0; index < reader.length(region, offset); index++) {
        walk(reader.element(region, offset, index));
      }
      return;
    }
    if (astKind(word) !== AST_RECORD || reader.tag(region, offset) === AST_REFERENCE) {
      return;
    }
    if (reader.tag(region, offset) === AST_COMPOSITION) {
      const body = astPayload(reader.field(region, offset, AST_COMPOSITION_FIELDS.body));
      const args = reader.field(region, offset, AST_COMPOSITION_FIELDS.arguments);
      if (args !== 0) {
        bodies.push(
          [AST_REFERENCE_FIELDS.region, AST_REFERENCE_FIELDS.offset]
            .map((field) => astPayload(reader.field(region, body, field)))
            .join(':'),
        );
        walk(args);
      } else {
        // A binding over a fragment of the same region, such as the binding of the free placeholders at the root.
        const root = reader.follow(region, body, 0);
        if (reader.region === region) {
          walk(root);
        }
      }
      return;
    }
    for (let field = 0; field < AST_MAX_FIELDS; field++) {
      walk(reader.field(region, offset, field));
    }
  };
  walk(statement.root.root);
  return bodies;
}

const TAG_NAMES = Object.fromEntries(Object.entries(AST_TAG).map(([name, tag]) => [tag, name]));

/**
 * The resolved value `word` as a reader of a statement sees it: a call as
 * its name and arguments, a parameter record as its fields, and any other
 * record as the name of its tag.
 */
function shape(reader: ASTReader, region: number, environment: number, word: number): unknown {
  const offset = astPayload(word);
  if (astKind(word) === AST_LIST_KIND) {
    const elements = reader.elements(region, environment, word, []);
    const list: unknown[] = [];
    for (let at = 0; at < elements.length; at += 3) {
      list.push(shape(reader, elements[at]!, elements[at + 2]!, elements[at + 1]!));
    }
    return list;
  }
  if (astKind(word) !== AST_RECORD) {
    return word;
  }
  const tag = reader.tag(region, offset);
  if (tag === AST_PARAMETER) {
    return {
      parameter: reader.integer(region, offset, environment, AST_PARAMETER_FIELDS.position),
      type: reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type),
      float: reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.float),
      literal: reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.literal),
    };
  }
  if (tag !== AST_TAG.call) {
    return TAG_NAMES[tag];
  }
  const name = reader.string(region, offset, environment, CALL.name);
  const args = reader.value(region, offset, environment, CALL.args);
  return { [name!]: shape(reader, reader.region, reader.environment, args) };
}

/** {@link shape} of the root of `statement`. */
function rootShape(statement: StatementAST): unknown {
  const reader = new ASTReader(statement.regions);
  const root = reader.root(statement.root);
  return shape(reader, reader.region, reader.environment, root);
}

/** Which table keeps each region of `statement`, in the order the statement lists them. */
function regionOwners(statement: StatementAST, store: QueryInterningTable): string[] {
  return statement.regions.map((region) =>
    region === q.process.astRegion ? 'process' : region === store.astRegion ? 'store' : 'statement',
  );
}

/** The text and the values of `node` rendered for the chain of `interning`. */
function text(node: QueryNode, interning: QueryInterningTable): unknown {
  const result = rendered(node, { interning });
  return typeof result === 'string'
    ? result
    : {
        sql: (result as { sql: string }).sql,
        parameters: (result as { parameters?: unknown }).parameters,
      };
}

describe('template bodies with holes', () => {
  const u = q.uncached;
  const select = (...items: QueryNode[]) =>
    u.select({ items: items.map((item) => u.selectItem(item as never)), from: u.ident('t') });

  it('composes each invocation as a composition over the one body fragment that the process table keeps', () => {
    using region = ASTRegion.create(false);
    const scaled = q.template(
      { value: 'expression', scale: 'number', label: 'string', exact: 'bool' },
      ({ value, scale, label, exact }, tq) => tq.call('f', [scale, value, label, exact, scale]),
    );
    const statement = select(
      scaled.bind({
        value: u.ident('a'),
        scale: u.number(3),
        label: u.string('x'),
        exact: u.bool(true),
      }),
      scaled.bind({
        value: u.param(undefined, 7, 'int64'),
        scale: u.number(1.5),
        label: u.string("it's"),
        exact: u.bool(false),
      }),
    );
    using first = clickhouseDialect.ast(statement, options(region, q.process));
    const kept = scaled.keptBody('clickhouse');
    using second = clickhouseDialect.ast(statement, options(region, q.process));
    const bodies = composedBodies(first.statement);
    const printed = printAST(first.statement, LINE);
    expect({
      keptByProcess: kept !== undefined && kept.fragment.region === q.process.astRegion,
      holes: kept?.holes,
      keptOnce: scaled.keptBody('clickhouse') === kept,
      bodies: bodies.map((body) => body === bodies[0]),
      bodyIsKept: bodies[0] === `${kept?.fragment.region.id}:${kept?.fragment.offset}`,
      regions: regionOwners(first.statement, q.process),
      sameLength: first.statement.root.length === second.statement.root.length,
      sql: printed.sql,
      parameters: printed.parameters,
      // The values take their positions in the order of the slots at each invocation.
      positions: first.statement.parameters,
    }).toEqual({
      keptByProcess: true,
      holes: [0, 1, 2, 3],
      keptOnce: true,
      bodies: [true, true],
      bodyIsKept: true,
      regions: ['statement', 'process'],
      sameLength: true,
      // A literal slot value prints as a literal and has no placeholder: only the bound parameter has one.
      sql: "SELECT f(3, a, 'x', true, 3), f(1.5, {qp3:Int64}, 'it\\'s', false, 1.5) FROM t",
      parameters: { qp3: 7 },
      positions: ['3', 'x', true, 7, '1.5', "it's", false],
    });
  });

  it('prints a literal slot value as its literal at a root and below a parent, with one structure for every value', () => {
    using region = ASTRegion.create(false);
    const offset = q.template({ n: 'number', by: 'expression' }, ({ n, by }, tq) =>
      tq.binary(tq.binary(tq.ident('a'), { add: {} }, n), { add: {} }, by),
    );
    const invocation = (n: number) =>
      offset.bind({ n: u.number(n), by: u.param(undefined, 7, 'int64') }) as QueryExpressionNode;
    const below = (n: number) => u.call('f', [invocation(n)]);
    const rendered = ({ sql, parameters }: RenderedQuery) => ({ sql, parameters });
    const forms = (n: number) => ({
      root: rendered(clickhouseDialect.render(invocation(n))),
      below: rendered(clickhouseDialect.render(below(n))),
      expression: renderQueryExpressionNode(invocation(n)),
    });
    using five = clickhouseDialect.ast(below(5), options(region, q.process));
    using six = clickhouseDialect.ast(below(6), options(region, q.process));
    using rootFive = clickhouseDialect.ast(invocation(5), options(region, q.process));
    using rootSix = clickhouseDialect.ast(invocation(6), options(region, q.process));
    expect({
      five: forms(5),
      six: forms(6),
      sameHash: [
        five.statement.root.hashEquals(six.statement.root),
        rootFive.statement.root.hashEquals(rootSix.statement.root),
      ],
      shape: rootShape(five.statement),
      positions: [five.statement.parameters, six.statement.parameters],
    }).toEqual({
      // The value has no entry among the parameters, and it keeps its position.
      five: {
        root: { sql: 'a + 5 + {qp1:Int64}', parameters: { qp1: 7 } },
        below: { sql: 'f(a + 5 + {qp1:Int64})', parameters: { qp1: 7 } },
        expression: { sql: 'a + 5 + {qp1:Int64}', parameters: { qp1: 7 } },
      },
      six: {
        root: { sql: 'a + 6 + {qp1:Int64}', parameters: { qp1: 7 } },
        below: { sql: 'f(a + 6 + {qp1:Int64})', parameters: { qp1: 7 } },
        expression: { sql: 'a + 6 + {qp1:Int64}', parameters: { qp1: 7 } },
      },
      sameHash: [true, true],
      // The record of the value holds its position and no value.
      shape: {
        f: [
          {
            plus: [
              {
                plus: [
                  'identifier',
                  { parameter: 0, type: 'Float64', float: false, literal: true },
                ],
              },
              { parameter: 1, type: 'Int64', float: false, literal: false },
            ],
          },
        ],
      },
      positions: [
        ['5', 7],
        ['6', 7],
      ],
    });
  });

  it('composes a literal slot value that does not bind, and a value of another slot kind, as an expression', () => {
    const scaled = q.template(
      { value: 'expression', scale: 'number', label: 'literal' },
      ({ value, scale, label }, tq) => tq.call('f', [value, scale, label]),
    );
    const invoke = (scale: QueryNode, label: QueryNode) =>
      scaled.invoke([u.ident('a'), scale, label]);
    expect(
      text(
        select(
          invoke(u.number(-2), u.string('x')),
          invoke(u.ident('n'), u.number(4)),
          invoke(u.string('wrong kind'), u.null()),
          invoke(u.number(2), u.bool(true)),
        ),
        q.process,
      ),
    ).toEqual({
      sql: "SELECT f(a, -2, 'x'), f(a, n, 4), f(a, 'wrong kind', NULL), f(a, 2, true) FROM t",
      parameters: undefined,
    });
  });

  it('passes the slots of an outer body to the invocation that it nests', () => {
    using region = ASTRegion.create(false);
    const rounded = q.template({ value: 'expression', digits: 'number' }, ({ value, digits }, tq) =>
      tq.call('round', [value, digits]),
    );
    const squared = q.template({ value: 'expression', digits: 'number' }, ({ value, digits }, tq) =>
      tq.call('abs', [rounded.nest({ value: tq.binary(value, { multiply: {} }, value), digits })]),
    );
    const statement = select(
      squared.bind({ value: u.param(undefined, 7, 'int64'), digits: u.number(2) }),
      rounded.bind({ value: u.ident('c'), digits: u.number(1) }),
    );
    using composed = clickhouseDialect.ast(statement, options(region, q.process));
    const printed = printAST(composed.statement, LINE);
    const [outer, inner] = [squared.keptBody('clickhouse'), rounded.keptBody('clickhouse')];
    expect({
      holes: [outer?.holes, inner?.holes],
      // The statement composes over the outer body and, for the second item, over the inner one.
      bodies: composedBodies(composed.statement).map((body) =>
        body === `${outer?.fragment.region.id}:${outer?.fragment.offset}` ? 'outer' : 'inner',
      ),
      sql: printed.sql,
      parameters: printed.parameters,
    }).toEqual({
      holes: [
        [0, 1],
        [0, 1],
      ],
      bodies: ['outer', 'inner'],
      sql: 'SELECT abs(round({qp0:Int64} * {qp0:Int64}, 2)), round(c, 1) FROM t',
      parameters: { qp0: 7 },
    });
  });

  it('lists the free placeholders of a kept node and a kept body on their fragments', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    // A closed node holds no placeholder node; its free placeholders are those of its text leaves.
    const closed = b.call('concat', [
      b.syntax.expression('toString(x + {low:Int64})'),
      b.syntax.expression('{p:String} || {low:Int64}'),
    ]);
    const tagged = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.binary(value, { greater_than: {} }, tq.placeholder('floor', 'float64')),
    );
    const statement = b.select({
      items: [b.selectItem(closed), u.selectItem(tagged.bind({ value: u.ident('c') }))],
      from: b.ident('t'),
    });
    using composed = clickhouseDialect.ast(statement, options(region, store));
    expect({
      node: closed.keptAST('clickhouse')?.placeholders,
      body: tagged.keptAST('clickhouse')?.placeholders,
      sql: printAST(composed.statement, LINE).sql,
    }).toEqual({
      node: [
        { name: 'low', type: 'Int64' },
        { name: 'p', type: 'String' },
      ],
      body: [{ name: 'floor', type: 'Float64' }],
      sql: 'SELECT concat(toString(x + {qp0:Int64}), {qp1:String} || {qp0:Int64}), c > {qp2:Float64} FROM t',
    });
  });

  it('counts the lists of kept fragments and the compositions that read them', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      const b = store.cached;
      const tagged = q.template({ value: 'expression' }, ({ value }, tq) =>
        tq.binary(value, { greater_than: {} }, tq.placeholder('floor', 'float64')),
      );
      const outer = b.call('toString', [tagged.bind({ value: b.ident('c') })]);
      using composed = clickhouseDialect.ast(
        b.select({ items: [b.selectItem(outer)], from: b.ident('t') }),
        options(region, store),
      );
      const { keptFragments } = accounting.engine.take();
      expect({ keptFragments, sql: printAST(composed.statement, LINE).sql }).toEqual({
        // The statement keeps one fragment, and reads its list of free placeholders.
        keptFragments: {
          composed: 1,
          placeholders: {
            nonEmpty: 1,
            entries: 1,
            readsByKept: 0,
            readsByStatement: 1,
            neverReadByStatement: 0,
          },
          readTables: {
            nonEmpty: 0,
            entries: 0,
            readsByKept: 0,
            readsByStatement: 0,
            neverReadByStatement: 0,
          },
        },
        sql: 'SELECT toString(c > {qp0:Float64}) FROM t',
      });
    } finally {
      disableNodeAccounting();
    }
  });

  it('binds the names that a level scope renames around a body with placeholders', () => {
    using store = q.table();
    const tagged = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.binary(
        tq.binary(value, { equal: {} }, tq.placeholder('_n', 'string')),
        { or: {} },
        tq.binary(value, { greater_than: {} }, tq.placeholder('low', 'int64')),
      ),
    );
    const level = (item: QueryNode, from: QueryNode, suffix: string | undefined) =>
      u.select({
        items: [u.selectItem(item as never)],
        from: from as never,
        context: suffix === undefined ? undefined : { parameters: { suffix, names: ['_n'] } },
      });
    const statement = level(
      tagged.bind({ value: u.ident('a') }),
      level(tagged.bind({ value: u.placeholder('_n', 'string') }), u.ident('t'), '_1'),
      undefined,
    );
    const sql =
      'SELECT a = {_n:String} OR a > {low:Int64} FROM (SELECT {_n_1:String} = {_n_1:String} OR {_n_1:String} > {low:Int64} FROM t)';
    expect({
      flagged: tagged.keptAST('clickhouse') === undefined,
      process: text(statement, q.process),
      store: text(statement, store),
      levels: rendered(statement, { levels: true, interning: store }),
    }).toEqual({
      flagged: true,
      process: { sql, parameters: undefined },
      store: { sql, parameters: undefined },
      levels: expect.objectContaining({ sql }),
    });
    expect(tagged.keptAST('clickhouse')?.region).toBe(q.process.astRegion);
  });

  it('composes a template inline, with the text of the body in the statement, when its body has no fragment with holes', () => {
    const window = u.windowSpecification({ partition_by: [u.ident('p')] });
    const cases: Record<
      string,
      { template: QueryTemplate<SlotTypes, QueryNode>; args: SlotBinding[]; sql: string }
    > = {
      chainedSlot: {
        template: q.template({ value: 'expression' }, ({ value }, tq) =>
          tq.binary(value, { and: {} }, tq.ident('ok')),
        ),
        args: [u.binary(u.ident('a'), { and: {} }, u.ident('c'))],
        sql: 'SELECT a AND c AND ok FROM t',
      },
      existsSlot: {
        template: q.template({ query: 'expression' }, ({ query }, tq) =>
          tq.call('exists', [query]),
        ),
        args: [u.scalarSubquery(select(u.number(1)))],
        sql: 'SELECT EXISTS (SELECT 1 FROM t) FROM t',
      },
      windowedSlot: {
        template: q.template({ value: 'expression' }, ({ value }, tq) =>
          tq.coalesce([tq.over(value, window), tq.number(0)]),
        ),
        args: [u.call('sum', [u.ident('a')])],
        sql: 'SELECT coalesce(sum(a) OVER (PARTITION BY p), 0) FROM t',
      },
      positionName: {
        template: q.template({ value: 'expression' }, ({ value }, tq) =>
          tq.binary(value, { add: {} }, tq.placeholder('qp0', 'int64')),
        ),
        args: [u.ident('a')],
        sql: 'SELECT a + {qp0:Int64} FROM t',
      },
    };
    const results = Object.fromEntries(
      Object.entries(cases).map(([name, { template, args }]) => {
        const statement = select(template.invoke(args) as QueryNode);
        const first = text(statement, q.process);
        return [
          name,
          {
            sql: typeof first === 'string' ? first : (first as { sql: string }).sql,
            inline: template.composesInline('clickhouse'),
            kept: template.keptAST('clickhouse') !== undefined,
            again:
              (text(statement, q.process) as { sql: string }).sql ===
              (first as { sql: string }).sql,
          },
        ];
      }),
    );
    expect(results).toEqual(
      Object.fromEntries(
        Object.entries(cases).map(([name, { sql }]) => [
          name,
          { sql, inline: true, kept: false, again: true },
        ]),
      ),
    );
  });

  it('keeps a body whose level holds its context, and composes it inline where a statement marks its levels', () => {
    const levelled = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('f', [
        value,
        tq.scalarSubquery(
          tq.select({
            items: [tq.selectItem(tq.placeholder('_n', 'string'))],
            context: { parameters: { suffix: '_2', names: ['_n'] } },
          }),
        ),
      ]),
    );
    const statement = select(levelled.invoke([u.ident('a')]) as QueryNode);
    using region = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(statement, options(region, q.process));
    const marked = rendered(statement, { levels: true, interning: q.process }) as {
      sql: string;
      levels: unknown[];
    };
    expect({
      kept: levelled.keptBody('clickhouse')?.fragment.region === q.process.astRegion,
      // The body holds the names that the level's context gives.
      placeholders: levelled.keptAST('clickhouse')?.placeholders,
      inline: levelled.composesInline('clickhouse'),
      sql: printAST(composed.statement, LINE).sql,
      marked: { sql: marked.sql, levels: marked.levels.length },
    }).toEqual({
      kept: true,
      placeholders: [{ name: '_n_2', type: 'String' }],
      inline: false,
      // The statement gives the free placeholder a position.
      sql: 'SELECT f(a, (SELECT {qp0:String})) FROM t',
      marked: { sql: 'SELECT f(a, (SELECT {_n_2:String})) FROM t', levels: 1 },
    });
  });

  it('refuses at compose time what the inline composition of a body refuses, with the same error', () => {
    const scaled = q.template({ value: 'expression', scale: 'number' }, ({ value, scale }, tq) =>
      tq.call('f', [value, scale]),
    );
    const nesting = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('g', [scaled.nest({ value, scale: tq.number(1) })]),
    );
    const windowed = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.coalesce([tq.over(value, u.windowSpecification({})), tq.number(0)]),
    );
    const relation = u.aliasedRelation(u.ident('t'), u.unqualifiedIdentifier('x'));
    const failing = (node: unknown) =>
      rendered(select(node as QueryNode), { interning: q.process });
    const kept = text(select(scaled.bind({ value: u.ident('a'), scale: u.number(1) })), q.process);
    expect({
      kept,
      eligible: scaled.keptAST('clickhouse') !== undefined,
      // A slot that no entered invocation declares, as the body and as an argument.
      unboundBody: failing(scaled.prepared),
      unboundArgument: failing(nesting.prepared),
      missingArgument: failing(scaled.invoke([u.ident('a')])),
      listInNodeSlot: failing(scaled.invoke([[u.ident('a')], u.number(1)])),
      relationInExpressionSlot: [
        failing(scaled.invoke([relation, u.number(1)])),
        failing(u.call('f', [relation as never, u.number(1)])),
      ],
      // The body refuses the slot value, so the template composes inline and throws for each statement.
      refusedByBody: [
        failing(windowed.invoke([u.ident('a')])),
        failing(windowed.invoke([u.ident('a')])),
      ],
      refusedInline: windowed.composesInline('clickhouse'),
    }).toEqual({
      kept: { sql: 'SELECT f(a, 1) FROM t', parameters: undefined },
      eligible: true,
      unboundBody: 'QueryTemplateError: a slot node is read outside an invocation of its template',
      unboundArgument:
        'QueryTemplateError: a slot node is read outside an invocation of its template',
      missingArgument:
        'QueryTemplateError: A slot in a node position is bound to a list or a context.',
      listInNodeSlot:
        'QueryTemplateError: A slot in a node position is bound to a list or a context.',
      relationInExpressionSlot: Array.from(
        { length: 2 },
        () => 'LoweringError: a aliased_relation node is not an expression',
      ),
      refusedByBody: Array.from(
        { length: 2 },
        () => 'LoweringError: only a function call can take an OVER clause',
      ),
      refusedInline: true,
    });
  });

  it('keeps the call shape of a macro expansion for a reader of the statement', () => {
    using region = ASTRegion.create(false);
    const source = u.ident('a');
    const macros = {
      sha256_hex: u.macro({ sha256_hex: { source } }),
      iso_timestamp: u.macro({ iso_timestamp: { source } }),
      encode_route_segment: u.macro({ encode_route_segment: { source } }),
      list_slice: u.listSlice(source, 2),
    };
    const read = Object.fromEntries(
      Object.entries(macros).map(([name, macro]) => {
        using composed = composeExpressionAST(macro, options(region, q.process));
        return [
          name,
          {
            // The statement holds one composition over the kept body of the expansion.
            compositions: composedBodies(composed.statement).length,
            regions: regionOwners(composed.statement, q.process),
            shape: rootShape(composed.statement),
            parameters: composed.statement.parameters,
          },
        ];
      }),
    );
    const composition = { compositions: 1, regions: ['statement', 'process'] };
    const restored = (inner: unknown, depth: number): unknown =>
      depth === 0 ? inner : { replaceAll: [restored(inner, depth - 1), 'string', 'string'] };
    expect(read).toEqual({
      sha256_hex: {
        ...composition,
        shape: { lower: [{ hex: [{ SHA256: ['identifier'] }] }] },
        parameters: [],
      },
      iso_timestamp: {
        ...composition,
        shape: {
          concat: [
            {
              substring: [
                {
                  formatDateTime: [
                    { toDateTime64: ['identifier', 'number', 'string'] },
                    'string',
                    'string',
                  ],
                },
                'number',
                'number',
              ],
            },
            'string',
          ],
        },
        parameters: [],
      },
      encode_route_segment: {
        ...composition,
        shape: restored({ encodeURLComponent: ['identifier'] }, 6),
        parameters: [],
      },
      list_slice: {
        ...composition,
        shape: {
          arraySlice: [
            'identifier',
            { parameter: 0, type: 'Float64', float: false, literal: true },
          ],
        },
        parameters: ['2'],
      },
    });
  });

  it('renders the same text whichever table keeps a body, and when none does', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const b = store.cached;
    // The body holds a node of the store, so the table of the store keeps its fragment.
    const stored = q.template({ value: 'expression', scale: 'number' }, ({ value, scale }, tq) =>
      tq.call('g', [value, b.ident('kept_k'), scale]),
    );
    const statement = u.select({
      items: [
        u.selectItem(stored.bind({ value: u.ident('a'), scale: u.number(2) })),
        u.selectItem(b.call('h', [b.macro({ sha256_hex: { source: b.ident('a') } })])),
        // The literal slot value takes a position, so the closed node keeps no fragment.
        u.selectItem(b.call('h', [b.listSlice(b.ident('xs'), 2)])),
      ],
      from: u.ident('t'),
      where: u.binary(
        b.macro({ timerange: { source: b.ident('ts'), start: b.number(1), end: b.number(2) } }),
        { and: {} },
        stored.bind({ value: u.param(undefined, 7, 'int64'), scale: u.number(0.5) }),
      ),
    });
    const expected = {
      sql: 'SELECT g(a, kept_k, 2), h(lower(hex(SHA256(a)))), h(arraySlice(xs, 2)) FROM t WHERE ts >= fromUnixTimestamp64Milli(1) AND ts < fromUnixTimestamp64Milli(2) AND g({qp2:Int64}, kept_k, 0.5)',
      parameters: { qp2: 7 },
    };
    const keptBy = () => {
      const kept = stored.keptAST('clickhouse');
      return kept === undefined ? 'none' : kept.region === store.astRegion ? 'store' : 'other';
    };
    const states: Record<string, unknown> = {};
    const state = (name: string, interning: QueryInterningTable) => {
      const before = keptBy();
      using composed = clickhouseDialect.ast(statement, options(region, interning));
      states[name] = {
        text: text(statement, interning),
        keptBefore: before,
        keptAfter: keptBy(),
        regions: regionOwners(composed.statement, store),
      };
    };
    // The chain of the process table does not reach the table of the body's nodes.
    state('unreached', q.process);
    state('written', store);
    state('kept', store);
    state('keptOutsideTheChain', q.process);
    const fragment = stored.keptAST('clickhouse');
    const mark = store.mark();
    mark.value([]);
    store.release(mark);
    const dropped = keptBy();
    state('afterRelease', store);
    expect({ states, dropped, keptAgain: stored.keptAST('clickhouse') !== fragment }).toEqual({
      states: {
        unreached: {
          text: expected,
          keptBefore: 'none',
          keptAfter: 'none',
          regions: ['statement', 'process'],
        },
        written: {
          text: expected,
          keptBefore: 'none',
          keptAfter: 'store',
          regions: ['statement', 'store', 'process'],
        },
        kept: {
          text: expected,
          keptBefore: 'store',
          keptAfter: 'store',
          regions: ['statement', 'store', 'process'],
        },
        keptOutsideTheChain: {
          text: expected,
          keptBefore: 'store',
          keptAfter: 'store',
          regions: ['statement', 'process'],
        },
        afterRelease: {
          text: expected,
          keptBefore: 'none',
          keptAfter: 'store',
          regions: ['statement', 'store', 'process'],
        },
      },
      dropped: 'none',
      keptAgain: true,
    });
  });

  it('writes into the kept region of a table only the fragments that an owner keeps', () => {
    using region = ASTRegion.create(false);
    /** The nodes of one store, and the words of its kept region after the statement that `items` gives composed twice. */
    const composeIn = (store: QueryInterningTable, unkept: boolean) => {
      const b = store.cached;
      const closed = closedCase(b);
      // The literal slot value takes a position.
      const positioned = b.call('h', [b.listSlice(b.ident('xs'), 2)]);
      // The placeholder has the name of a position.
      const leaf = b.syntax.expression('z = {qp7:Int64}');
      const named = b.call('h', [leaf]);
      // Both bodies hold a node of the store, so only the table of the store can keep them.
      const eligible = q.template({ value: 'expression' }, ({ value }, tq) =>
        tq.call('g', [value, b.ident('kept_k')]),
      );
      // The first operand of an `and` is a hole, whose argument decides whether the printer folds it.
      const ineligible = q.template({ value: 'expression' }, ({ value }, tq) =>
        tq.binary(value, { and: {} }, b.ident('kept_k')),
      );
      const statement = select(
        closed,
        eligible.bind({ value: u.ident('a') }),
        b.syntax.expression('lower(c)'),
        ...(unkept ? [positioned, named, ineligible.invoke([u.ident('a')]) as QueryNode] : [leaf]),
      );
      const compose = () => {
        using composed = clickhouseDialect.ast(statement, options(region, store));
        const kept = store.astRegion!;
        return {
          sql: printAST(composed.statement, LINE).sql,
          words: kept.writePoint,
          live: kept.live(0),
        };
      };
      const first = compose();
      const owned =
        entriesKeepingAST(store, 'clickhouse').length +
        (eligible.keptBody('clickhouse')?.fragment.region === store.astRegion ? 1 : 0);
      const second = compose();
      return {
        first,
        second,
        owned,
        closed: [positioned.closed, named.closed],
        keeps: closed.keptAST('clickhouse') !== undefined,
        keepsNone: [
          positioned.keptAST('clickhouse'),
          named.keptAST('clickhouse'),
          ineligible.keptBody('clickhouse'),
        ],
        // Neither node is composed for keeping again, and the body composes inline.
        composedAgain: [
          positioned.keepsAST,
          named.keepsAST,
          unkept && !ineligible.composesInline('clickhouse'),
        ],
      };
    };
    using store = q.table();
    using plain = q.table();
    const withUnkept = composeIn(store, true);
    // The same kept fragments in a statement without the nodes and the body that keep none.
    const withoutUnkept = composeIn(plain, false);
    const keptRegion = store.astRegion!;
    const generation = keptRegion.generation(0);
    expect({
      sql: withUnkept.first.sql,
      closed: withUnkept.closed,
      keeps: withUnkept.keeps,
      keepsNone: withUnkept.keepsNone,
      composedAgain: withUnkept.composedAgain,
      // Each fragment of the kept region is the one of an entry of the table or of the kept body.
      owned: [withUnkept.owned, withUnkept.first.live, withoutUnkept.first.live],
      // An attempt that keeps nothing writes no word into the kept region.
      sameWords: withUnkept.first.words === withoutUnkept.first.words,
      second: [withUnkept.second, withoutUnkept.second.words],
    }).toEqual({
      sql: "SELECT CASE WHEN a > 1 THEN 'high' WHEN a < 0 THEN 'low' ELSE toString(a) END, g(a, kept_k), lower(c), h(arraySlice(xs, 2)), h(z = {qp1:Int64}), a AND kept_k FROM t",
      closed: [true, true],
      keeps: true,
      keepsNone: [undefined, undefined, undefined],
      composedAgain: [false, false, false],
      owned: [4, 4, 4],
      sameWords: true,
      second: [withUnkept.first, withoutUnkept.first.words],
    });
    store.release(store.mark());
    // The release drops each fragment, so it lists the chunk and frees it.
    expect({ live: keptRegion.live(0), freed: keptRegion.generation(0) !== generation }).toEqual({
      live: 0,
      freed: true,
    });
  });
});

describe('statement template bodies', () => {
  const u = q.uncached;
  /** A select item over `value`, with its alias as a slot. */
  const doubled = q.template(
    'select_item',
    { alias: 'unqualified_identifier', value: 'expression' },
    ({ alias, value }, tq) =>
      tq.aliasedSelectItem(tq.selectItem(tq.binary(value, { multiply: {} }, tq.number(2))), alias),
  );
  /** A statement with a hole in each position that a statement template has one in. */
  const staged = q.template(
    'statement',
    {
      kind: 'select_item',
      extra: { list: 'select_item' },
      value: 'expression',
      bound: 'number',
      input: 'relation',
      context: 'context',
    },
    ({ kind, extra, value, bound, input, context }, tq) =>
      tq.select({
        items: [
          tq.selectStar(),
          kind,
          tq.aliasedSelectItem(
            tq.selectItem(tq.binary(tq.binary(value, { add: {} }, bound), { multiply: {} }, value)),
            u.unqualifiedIdentifier('scaled'),
          ),
          extra,
        ],
        from: input,
        where: tq.binary(value, { greater_than: {} }, bound),
        context,
      }),
  );
  const inner = u.select({ items: [u.selectStar()], from: u.ident('ext') });
  const statements = [
    staged.bind({
      kind: u.selectItemAs('kind', u.string('x')),
      extra: [doubled.bind({ alias: u.unqualifiedIdentifier('d'), value: u.ident('b') })],
      value: u.ident('a'),
      bound: u.number(1),
      input: u.ident('ext'),
      context: undefined,
    }),
    staged.bind({
      kind: u.selectItemAs('kind', u.ident('k')),
      extra: [
        doubled.bind({ alias: u.unqualifiedIdentifier('e'), value: u.ident('c') }),
        u.selectItem(u.ident('f')),
      ],
      value: u.ident('b'),
      bound: u.number(7),
      input: inner,
      context: { level: 0 },
    }),
  ] as QueryNode[];
  const expected = [
    "SELECT *, 'x' AS kind, (a + 1) * a AS scaled, b * 2 AS d FROM ext WHERE a > 1",
    'SELECT *, k AS kind, (b + 7) * b AS scaled, c * 2 AS e, f FROM (SELECT * FROM ext) WHERE b > 7',
  ];

  it('composes each statement over the one body fragment, with an argument for each hole', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    using first = clickhouseDialect.ast(statements[0]!, options(region, store));
    using second = clickhouseDialect.ast(statements[1]!, options(region, store));
    const kept = staged.keptBody('clickhouse');
    const item = doubled.keptBody('clickhouse');
    const body = `${kept?.fragment.region.id}:${kept?.fragment.offset}`;
    expect({
      // A statement template that holds no node of a store keeps its body in the table of the statements.
      keptByStore: kept?.fragment.region === store.astRegion,
      holes: kept?.holes.map((slot) => staged.slotNames[slot]),
      itemHoles: item?.holes.map((slot) => doubled.slotNames[slot]),
      bodies: [first, second].map((composed) => composedBodies(composed.statement).includes(body)),
      sql: [first, second].map((composed) => printAST(composed.statement, LINE).sql),
      // The text is the text of the invocations composed inline.
      rendered: statements.map(
        (statement) => (rendered(statement, { interning: store }) as { sql: string }).sql,
      ),
      positions: [first.statement.parameters, second.statement.parameters],
    }).toEqual({
      keptByStore: true,
      holes: ['kind', 'extra', 'value', 'bound', 'input'],
      itemHoles: ['alias', 'value'],
      bodies: [true, true],
      sql: expected,
      rendered: expected,
      positions: [['1'], ['7']],
    });
  });

  it('keeps one copy of the body for the kept statements of two invocations', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const keptStatements = statements.map((statement) => {
      using composed = clickhouseDialect.ast(statement, options(region, store));
      return store.keepStatement(composed, statement);
    });
    const body = staged.keptBody('clickhouse')!.fragment;
    expect({
      distinct: keptStatements[0] !== keptStatements[1],
      // Each kept statement copies its root, which references the body that the table keeps once.
      copies: keptStatements.map((kept) => kept.fragments.length),
      bodyCopied: keptStatements.some((kept) =>
        kept.fragments.some((fragment) => fragment.hashEquals(body)),
      ),
      referenced: keptStatements.map((kept) =>
        composedBodies({ root: kept.root, regions: kept.regions, parameters: [] }).includes(
          `${body.region.id}:${body.offset}`,
        ),
      ),
    }).toEqual({ distinct: true, copies: [1, 1], bodyCopied: false, referenced: [true, true] });
  });

  it('composes inline a use whose context renames names or whose statement marks its levels', () => {
    using store = q.table();
    const named = q.template(
      'statement',
      { value: 'expression', context: 'context' },
      (slots, tq) =>
        tq.select({
          items: [tq.selectItem(slots.value)],
          from: tq.ident('ext'),
          where: tq.binary(slots.value, { greater_than: {} }, tq.placeholder('low', 'int64')),
          context: slots.context,
        }),
    );
    const use = (context: QueryRenderContext | undefined) =>
      named.bind({ value: u.ident('a'), context }) as QueryNode;
    const renaming = { parameters: { suffix: '_1', names: ['low'] } };
    const composedOver = (node: QueryNode, levels: boolean) => {
      using region = ASTRegion.create(false);
      using composed = clickhouseDialect.ast(node, { ...options(region, store), levels });
      return composedBodies(composed.statement).length;
    };
    expect({
      sql: [use(undefined), use(renaming)].map(
        (node) => (rendered(node, { interning: store }) as { sql: string }).sql,
      ),
      compositions: {
        plain: composedOver(use(undefined), false),
        renaming: composedOver(use(renaming), false),
        marked: composedOver(use(undefined), true),
      },
      inline: named.composesInline('clickhouse'),
    }).toEqual({
      sql: ['SELECT a FROM ext WHERE a > {low:Int64}', 'SELECT a FROM ext WHERE a > {low_1:Int64}'],
      compositions: { plain: 1, renaming: 0, marked: 0 },
      inline: false,
    });
  });

  it('keeps the body through a release whose mark visits an invocation, and drops it at one that does not', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const compose = () => {
      using composed = clickhouseDialect.ast(statements[0]!, options(region, store));
      return printAST(composed.statement, LINE).sql;
    };
    compose();
    const body = staged.keptAST('clickhouse');
    const visiting = store.mark();
    visiting.value(statements[0]);
    store.release(visiting);
    const kept = staged.keptAST('clickhouse');
    const other = store.mark();
    other.value([]);
    store.release(other);
    const dropped = staged.keptAST('clickhouse');
    const sql = compose();
    const [sql0] = expected;
    expect({
      keptThroughVisit: kept === body && body !== undefined,
      dropped: dropped === undefined,
      // The next statement writes the body into the table again.
      keptAgain:
        staged.keptAST('clickhouse') !== undefined && staged.keptAST('clickhouse') !== body,
      sql,
    }).toEqual({ keptThroughVisit: true, dropped: true, keptAgain: true, sql: sql0 });
  });
});

/**
 * What two statements of one statement template share: whether the table
 * keeps the body, whether each statement composes over it, whether a kept
 * statement copies a record of it, and the text of each statement, which a
 * statement of the same records built without the template prints too.
 */
function sharedBody(
  template: QueryTemplate<SlotTypes, QueryNode>,
  uses: readonly QueryNode[],
  inline: readonly QueryNode[],
): unknown {
  using store = q.table();
  using region = ASTRegion.create(false);
  const composed = uses.map((use) => {
    using statement = clickhouseDialect.ast(use, options(region, store));
    return {
      sql: printAST(statement.statement, LINE).sql,
      kept: store.keepStatement(statement, use),
    };
  });
  const body = template.keptBody('clickhouse')?.fragment;
  const at = body === undefined ? '' : `${body.region.id}:${body.offset}`;
  return {
    kept:
      body === undefined
        ? 'none'
        : body.region === store.astRegion
          ? 'store'
          : body.region === q.process.astRegion
            ? 'process'
            : 'other',
    inline: template.composesInline('clickhouse'),
    referenced: composed.map(({ kept }) =>
      composedBodies({ root: kept.root, regions: kept.regions, parameters: [] }).includes(at),
    ),
    // A kept statement copies its root, which references the body that the table keeps once.
    copies: composed.map(({ kept }) => kept.fragments.length),
    bodyCopied: composed.some(
      ({ kept }) => body !== undefined && kept.fragments.some((copy) => copy.hashEquals(body)),
    ),
    equalText: composed.map(({ sql }, index) => {
      using alone = clickhouseDialect.ast(inline[index]!, options(region, store));
      return sql === printAST(alone.statement, LINE).sql;
    }),
    sql: composed.map(({ sql }) => sql),
  };
}

/** What {@link sharedBody} returns for statements that share a body that `kept` keeps and print `sql`. */
function sharing(sql: readonly string[], kept: 'store' | 'process' = 'store'): unknown {
  return {
    kept,
    inline: false,
    referenced: sql.map(() => true),
    copies: sql.map(() => 1),
    bodyCopied: false,
    equalText: sql.map(() => true),
    sql,
  };
}

describe('optional holes', () => {
  const u = q.uncached;
  const projection = q.template(
    'statement',
    {
      value: 'expression',
      input: { optional: 'relation' },
      where: { optional: 'expression' },
      group_by: { optional: 'group_by_clause' },
      having: { optional: 'expression' },
      limit: { optional: 'number' },
      offset: { optional: 'number' },
    },
    (slots, tq) =>
      tq.select({
        items: [tq.selectItem(slots.value)],
        from: slots.input,
        where: slots.where,
        group_by: slots.group_by,
        having: slots.having,
        fetch: { count: slots.limit },
        offset: slots.offset,
      }),
  );
  const values = [
    {
      value: u.ident('a'),
      input: undefined,
      where: undefined,
      group_by: undefined,
      having: undefined,
      limit: undefined,
      offset: undefined,
    },
    {
      value: u.ident('b'),
      input: u.ident('ext'),
      where: u.binary(u.ident('b'), { greater_than: {} }, u.number(1)),
      group_by: u.groupBy([u.ident('b')]),
      having: u.binary(u.call('count', []), { greater_than: {} }, u.number(2)),
      limit: u.number(5),
      offset: u.number(3),
    },
  ] as const;

  it('composes uses that bind no value and uses that bind one over one body', () => {
    const plain = (value: (typeof values)[number]) =>
      u.select({
        items: [u.selectItem(value.value)],
        ...(value.input !== undefined && { from: value.input }),
        ...(value.where !== undefined && { where: value.where }),
        ...(value.group_by !== undefined && { group_by: value.group_by }),
        ...(value.having !== undefined && { having: value.having }),
        ...(value.limit !== undefined && { fetch: { count: value.limit } }),
        ...(value.offset !== undefined && { offset: value.offset }),
      });
    expect(
      sharedBody(
        projection,
        values.map((value) => projection.bind(value) as QueryNode),
        values.map(plain),
      ),
    ).toEqual(
      sharing([
        'SELECT a',
        'SELECT b FROM ext WHERE b > 1 GROUP BY b HAVING count() > 2 LIMIT 3, 5',
      ]),
    );
  });

  it('composes inline a use whose GROUP BY adds a rollup to its select', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const use = projection.bind({
      ...values[0],
      input: u.ident('ext'),
      group_by: u.groupBy([u.rollup([u.ident('a'), u.ident('b')])]),
    }) as QueryNode;
    using composed = clickhouseDialect.ast(use, options(region, store));
    expect({
      compositions: composedBodies(composed.statement).length,
      inline: projection.composesInline('clickhouse'),
      sql: printAST(composed.statement, LINE).sql,
    }).toEqual({
      compositions: 0,
      inline: false,
      sql: 'SELECT a FROM ext GROUP BY a, b WITH ROLLUP',
    });
  });
});

describe('list holes', () => {
  const u = q.uncached;
  const ranked = q.template(
    'statement',
    {
      args: { list: 'expression' },
      partition: { list: 'expression' },
      keys: { list: 'grouping_element' },
      order_by: { list: 'sort' },
    },
    (slots, tq) =>
      tq.select({
        items: [
          tq.selectItemAs('r', tq.call('f', [tq.ident('a'), slots.args])),
          tq.selectItemAs(
            'w',
            tq.over(
              tq.call('row_number', []),
              tq.windowSpecification({ partition_by: slots.partition }),
            ),
          ),
        ],
        from: tq.ident('ext'),
        group_by: slots.keys,
        order_by: slots.order_by,
      }),
  );
  const values: {
    args: QueryExpressionNode[];
    partition: QueryExpressionNode[];
    keys: QueryGroupingElementNode[];
    order_by: QuerySortNode[];
  }[] = [
    { args: [], partition: [], keys: [u.ident('a')], order_by: [] },
    {
      args: [u.ident('b'), u.number(2)],
      partition: [u.ident('p'), u.ident('q')],
      keys: [u.ident('a'), u.ident('p')],
      order_by: [u.sort(u.ident('a'), { direction: { desc: {} } }), u.sort(u.ident('p'))],
    },
  ];
  const plain = (value: (typeof values)[number]) =>
    u.select({
      items: [
        u.selectItemAs('r', u.call('f', [u.ident('a'), ...value.args])),
        u.selectItemAs(
          'w',
          u.over(
            u.call('row_number', []),
            u.windowSpecification({ partition_by: value.partition }),
          ),
        ),
      ],
      from: u.ident('ext'),
      group_by: value.keys,
      order_by: value.order_by,
    });

  it('splices the list argument of each list position, and reads an empty one as the absent clause', () => {
    expect(
      sharedBody(
        ranked,
        values.map((value) => ranked.bind(value) as QueryNode),
        values.map(plain),
      ),
    ).toEqual(
      sharing([
        'SELECT f(a) AS r, row_number() OVER () AS w FROM ext GROUP BY a',
        'SELECT f(a, b, 2) AS r, row_number() OVER (PARTITION BY p, q) AS w FROM ext GROUP BY a, p ORDER BY a DESC, p',
      ]),
    );
  });

  it('composes inline a use whose sole sort is ALL or whose sole grouping element is a rollup', () => {
    using store = q.table();
    using region = ASTRegion.create(false);
    const compositions = (value: (typeof values)[number]) => {
      using composed = clickhouseDialect.ast(
        ranked.bind(value) as QueryNode,
        options(region, store),
      );
      return {
        compositions: composedBodies(composed.statement).length,
        sql: printAST(composed.statement, LINE).sql,
      };
    };
    expect({
      all: compositions({ ...values[0]!, order_by: [u.sort(u.syntax.expression('ALL'))] }),
      rollup: compositions({ ...values[0]!, keys: [u.rollup([u.ident('a'), u.ident('p')])] }),
      inline: ranked.composesInline('clickhouse'),
    }).toEqual({
      all: {
        compositions: 0,
        sql: 'SELECT f(a) AS r, row_number() OVER () AS w FROM ext GROUP BY a ORDER BY ALL',
      },
      rollup: {
        compositions: 0,
        sql: 'SELECT f(a) AS r, row_number() OVER () AS w FROM ext GROUP BY a, p WITH ROLLUP',
      },
      inline: false,
    });
  });

  it('composes inline a body whose list holds list slots alone, which a use can leave empty', () => {
    const twice = q.template(
      'statement',
      { first: { list: 'sort' }, second: { list: 'sort' } },
      (slots, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: tq.ident('ext'),
          order_by: [slots.first, slots.second],
        }),
    );
    using store = q.table();
    const sql = rendered(twice.bind({ first: [], second: [] }) as QueryNode, {
      interning: store,
    }) as { sql: string };
    expect({ sql: sql.sql, inline: twice.composesInline('clickhouse') }).toEqual({
      sql: 'SELECT * FROM ext',
      inline: true,
    });
  });
});

describe('list macros', () => {
  const u = q.uncached;
  it('composes the list and list concatenation macros over one body each', () => {
    const uses = {
      list: [u.list([u.ident('a'), u.number(2)]), u.list([u.ident('b')])],
      listConcat: [
        u.listConcat([u.ident('xs'), u.list([u.ident('a')])]),
        u.listConcat([u.ident('ys')]),
      ],
    };
    const plain = {
      list: [u.call('array', [u.ident('a'), u.number(2)]), u.call('array', [u.ident('b')])],
      listConcat: [
        u.call('arrayConcat', [u.ident('xs'), u.call('array', [u.ident('a')])]),
        u.call('arrayConcat', [u.ident('ys')]),
      ],
    };
    const statement = (item: QueryNode) =>
      u.select({ items: [u.selectItem(item as QueryExpressionNode)], from: u.ident('t') });
    expect({
      list: sharedBody(
        macroExpansion({ list: { elements: [] } }).template as QueryTemplate<SlotTypes, QueryNode>,
        uses.list.map(statement),
        plain.list.map(statement),
      ),
      listConcat: sharedBody(
        macroExpansion({ list_concat: { lists: [] } }).template as QueryTemplate<
          SlotTypes,
          QueryNode
        >,
        uses.listConcat.map(statement),
        plain.listConcat.map(statement),
      ),
    }).toEqual({
      list: sharing(['SELECT array(a, 2) FROM t', 'SELECT array(b) FROM t'], 'process'),
      listConcat: sharing(
        ['SELECT arrayConcat(xs, array(a)) FROM t', 'SELECT arrayConcat(ys) FROM t'],
        'process',
      ),
    });
  });
});

describe('composed sub-templates', () => {
  const u = q.uncached;
  const scaled = q.template({ value: 'expression', factor: 'number' }, ({ value, factor }, tq) =>
    tq.binary(tq.call('abs', [value]), { multiply: {} }, factor),
  );
  const parent = q.template(
    'statement',
    { value: 'expression', bound: 'expression' },
    ({ value, bound }, tq) =>
      tq.select({
        items: [tq.selectItemAs('v', scaled.compose({ value, factor: tq.number(2) }))],
        from: tq.ident('ext'),
        where: tq.binary(
          scaled.compose({ value, factor: tq.number(3) }),
          { greater_than: {} },
          bound,
        ),
      }),
  );

  it('composes a parent body over the kept body of the sub-template it composes', () => {
    const values = [
      { value: u.ident('a'), bound: u.number(1) },
      { value: u.ident('b'), bound: u.ident('c') },
    ];
    const plain = ({ value, bound }: (typeof values)[number]) => {
      const scale = (factor: number) =>
        u.binary(u.call('abs', [value]), { multiply: {} }, u.number(factor));
      return u.select({
        items: [u.selectItemAs('v', scale(2))],
        from: u.ident('ext'),
        where: u.binary(scale(3), { greater_than: {} }, bound),
      });
    };
    const result = sharedBody(
      parent,
      values.map((value) => parent.bind(value) as QueryNode),
      values.map(plain),
    );
    using store = q.table();
    using region = ASTRegion.create(false);
    using _composed = clickhouseDialect.ast(parent.bind(values[0]!) as QueryNode, {
      ...options(region, store),
    });
    const body = parent.keptBody('clickhouse')!.fragment;
    const child = scaled.keptBody('clickhouse')!.fragment;
    expect({
      result,
      child: child.region === q.process.astRegion,
      // The sub-template's body is written once, and the parent's body composes over it twice.
      composedInParent: composedBodies({
        root: body,
        regions: [store.astRegion!, q.process.astRegion!],
        parameters: [],
      }),
    }).toEqual({
      result: sharing([
        'SELECT abs(a) * 2 AS v FROM ext WHERE abs(a) * 3 > 1',
        'SELECT abs(b) * 2 AS v FROM ext WHERE abs(b) * 3 > c',
      ]),
      child: true,
      composedInParent: [
        `${child.region.id}:${child.offset}`,
        `${child.region.id}:${child.offset}`,
      ],
    });
  });
});

describe('values that a body fixes', () => {
  const u = q.uncached;
  const filtered = q.template('statement', { value: 'expression' }, (slots, tq) =>
    tq.select({
      items: [
        tq.selectItemAs('v', tq.binary(slots.value, { add: {} }, tq.param(undefined, 7, 'int64'))),
      ],
      from: u.syntax.statement({
        sql: 'SELECT * FROM ext WHERE x > {low:Int64}',
        parameters: { low: 3 },
      }),
      where: u.syntax.expression({ sql: 'x < {high:Int64}', parameters: { high: 9 } }),
    }),
  );

  it('gives each value of the body a position of each statement that composes over it', () => {
    const values = [u.ident('a'), u.ident('b')];
    const plain = (value: QueryExpressionNode) =>
      u.select({
        items: [u.selectItemAs('v', u.binary(value, { add: {} }, u.param(undefined, 7, 'int64')))],
        from: u.syntax.statement({
          sql: 'SELECT * FROM ext WHERE x > {low:Int64}',
          parameters: { low: 3 },
        }),
        where: u.syntax.expression({ sql: 'x < {high:Int64}', parameters: { high: 9 } }),
      });
    const result = sharedBody(
      filtered,
      values.map((value) => filtered.bind({ value }) as QueryNode),
      values.map(plain),
    );
    using store = q.table();
    using region = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(filtered.bind({ value: values[0]! }) as QueryNode, {
      ...options(region, store),
    });
    const printed = printAST(composed.statement, LINE);
    expect({
      result,
      values: filtered.keptBody('clickhouse')?.values,
      parameters: printed.parameters,
    }).toEqual({
      result: sharing([
        'SELECT a + {qp0:Int64} AS v FROM (SELECT * FROM ext WHERE x > {qp1:Int64}) WHERE x < {qp2:Int64}',
        'SELECT b + {qp0:Int64} AS v FROM (SELECT * FROM ext WHERE x > {qp1:Int64}) WHERE x < {qp2:Int64}',
      ]),
      values: [
        { value: 7, type: 'Int64' },
        { value: 3, type: 'Int64' },
        { value: 9, type: 'Int64' },
      ],
      parameters: { qp0: 7, qp1: 3, qp2: 9 },
    });
  });
});
