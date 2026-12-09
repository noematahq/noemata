import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import { ALIASED, AST_TAG, CALL, CAST } from '../../artifacts/ast_tags.ts';
import { decodeAST, encodeAST, encodeASTRoot } from './ast_encode.ts';
import { SQLParseError, type SyntaxTree } from './parse_error.ts';
import { parse, parseExpression, parseGroupingElementSyntax, parseNameSyntax } from './parser.ts';
import { printAST, printASTFragment } from './print_ast.ts';
import {
  AbsentASTFieldError,
  ASTLiteralValueError,
  UnknownASTTagError,
} from './print_ast_errors.ts';
import { noemataStatements, verifiedRoundTrips } from './testing/fixtures.ts';
import { withoutSpans } from './testing/without_spans.ts';

const LINE = { pretty: false };

/** The tree that a syntax parser read. */
function treeOf<Tree>(read: SyntaxTree<Tree>): Tree {
  if ('failure' in read) {
    throw new Error(read.failure.reason);
  }
  return read.tree;
}

/** The modules that `file` and the modules it imports load when they run. */
function loadedModules(file: URL, seen = new Set<string>()): Set<string> {
  if (seen.has(file.href) || !file.pathname.includes('/clickhouse-sql/')) {
    return seen;
  }
  seen.add(file.href);
  const source = readFileSync(file, 'utf8');
  for (const [, specifier] of source.matchAll(/^import (?!type )[^;]*? from '(\.[^']+)';/gms)) {
    loadedModules(new URL(specifier!, file), seen);
  }
  return seen;
}

describe('printAST', () => {
  it('prints every corpus statement as text that reads as the same tree, on one line and pretty', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const statements = [
      ...noemataStatements(),
      ...verifiedRoundTrips().map(({ original }) => original),
    ];
    let printed = 0;
    for (const sql of statements) {
      let tree;
      try {
        tree = parse(sql);
      } catch (error) {
        if (SQLParseError.is(error)) {
          continue;
        }
        throw error;
      }
      const fragment = encodeAST(writer, tree);
      const line = printASTFragment(fragment, LINE);
      const lineTree = withoutSpans(parse(line));
      expect(printASTFragment(encodeAST(writer, parse(line)), LINE)).toBe(line);
      expect(withoutSpans(parse(printASTFragment(fragment, { pretty: true })))).toEqual(lineTree);
      printed++;
    }
    expect(printed).toBeGreaterThan(2200);
  });

  it('prints a sort, a WITH entry and a named window in their own positions', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const select = parse(
      'WITH 1 + 1 AS two, c AS (SELECT 1) SELECT a FROM t WINDOW w AS (PARTITION BY a) ORDER BY a DESC NULLS LAST',
    );
    if (!('select' in select)) {
      throw new Error('not a select');
    }
    const sort = select.select.order_by![0]!;
    expect({
      sort: printASTFragment(encodeASTRoot(writer, 'sort', sort), LINE),
      items: select.select.with!.items.map((item) =>
        printASTFragment(encodeASTRoot(writer, 'with_item', item), LINE),
      ),
      window: printASTFragment(
        encodeASTRoot(writer, 'named_window', select.select.windows![0]!),
        LINE,
      ),
    }).toEqual({
      sort: 'a DESC NULLS LAST',
      items: ['1 + 1 AS two', 'c AS (SELECT 1)'],
      window: 'w AS (PARTITION BY a)',
    });
  });

  it('prints a grouping element and a name as the root of a fragment, on one line and pretty', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const both = (fragment: ReturnType<typeof encodeASTRoot>) => [
      printASTFragment(fragment, LINE),
      printASTFragment(fragment, { pretty: true }),
    ];
    const grouping = (sql: string) =>
      both(encodeASTRoot(writer, 'grouping_element', treeOf(parseGroupingElementSyntax(sql))));
    const repeated = (text: string) => [text, text];
    expect({
      expression: grouping('a+1'),
      rollup: grouping('rollup(a,b)'),
      cube: grouping('CUBE(a, toDate(b))'),
      sets: grouping('grouping sets ((a,b),(a),())'),
      name: both(
        encodeASTRoot(writer, 'name', treeOf(parseNameSyntax('db.{table:Identifier}.`a b`'))),
      ),
    }).toEqual({
      expression: repeated('a + 1'),
      rollup: repeated('ROLLUP(a, b)'),
      cube: repeated('CUBE(a, toDate(b))'),
      sets: repeated('GROUPING SETS ((a, b), (a), ())'),
      name: repeated('db.{table:Identifier}.`a b`'),
    });
    // What the printer wrote reads as the same element.
    const rollup = treeOf(parseGroupingElementSyntax('ROLLUP(a, b)'));
    expect(
      treeOf(
        parseGroupingElementSyntax(
          printASTFragment(encodeASTRoot(writer, 'grouping_element', rollup), LINE),
        ),
      ),
    ).toEqual(rollup);
  });

  it('rejects a record whose tag has no meaning in its position', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const sort = () => {
      const identifier = writer.record(AST_TAG.identifier, 1);
      const parts = writer.list(1);
      writer.element(parts, 0, writer.string('a'));
      writer.put(identifier, 0, parts);
      const record = writer.record(AST_TAG.sort, 1);
      writer.put(record, 0, identifier);
      return record;
    };
    const rootOf = (build: () => number) => writer.fragment(build, null);
    const failure = (build: () => number) => {
      try {
        return printASTFragment(rootOf(build), LINE);
      } catch (error) {
        return UnknownASTTagError.is(error) ? error.message : String(error);
      }
    };
    expect({
      root: failure(() => writer.record(AST_TAG.case_branch, 0)),
      withoutShape: failure(() => writer.record(200, 0)),
      expression: failure(() => {
        const aliased = writer.record(AST_TAG.aliased, 0b11);
        writer.put(aliased, ALIASED.expression, sort());
        writer.put(aliased, ALIASED.alias, writer.string('x'));
        return aliased;
      }),
      sort: failure(sort),
    }).toEqual({
      root: 'A case_branch record is not an expression.',
      withoutShape: 'A record of tag 200 is not an expression.',
      expression: 'A sort record is not an expression.',
      sort: 'a',
    });
  });

  it('rejects a required field that is absent or whose hole reads an absent argument', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const body = new ASTWriter(kept).fragment((writer) => {
      const aliased = writer.record(AST_TAG.aliased, 0b11);
      writer.put(aliased, ALIASED.expression, writer.hole(0));
      writer.put(aliased, ALIASED.alias, writer.string('x'));
      return aliased;
    }, null);
    const runWriter = new ASTWriter(run);
    const failure = (build: (writer: ASTWriter) => number) => {
      const root = runWriter.fragment(build, null);
      try {
        return printAST({ root, regions: [run, kept], parameters: [] }, LINE).sql;
      } catch (error) {
        return AbsentASTFieldError.is(error) ? error.message : String(error);
      }
    };
    expect({
      cast: failure((writer) => {
        const cast = writer.record(AST_TAG.cast, 1 << CAST.type);
        writer.put(cast, CAST.type, writer.string('Int64'));
        return cast;
      }),
      absentArgument: failure((writer) => {
        const args = writer.list(1);
        return writer.composition(body, args);
      }),
      shortArguments: failure((writer) => writer.composition(body, writer.list(0))),
      name: failure((writer) => writer.record(AST_TAG.call, 0)),
    }).toEqual({
      cast: 'A cast record holds no expression, which the printer requires.',
      absentArgument: 'A aliased record holds no expression, which the printer requires.',
      shortArguments: 'A aliased record holds no expression, which the printer requires.',
      name: 'A call record holds no name, which the printer requires.',
    });
  });

  it('loads no function catalog, no encoder, no scratch region and no lexer', () => {
    const modules = [...loadedModules(new URL('./print_ast.ts', import.meta.url))].map((href) =>
      href.slice(href.lastIndexOf('/clickhouse-sql/') + '/clickhouse-sql/'.length),
    );
    expect(modules).toContain('src/shared/print_ast.ts');
    expect(modules).toContain('artifacts/ast_tags.ts');
    expect(
      modules.filter((module) =>
        /(?:catalog|ast_encode|scratch_region|\/print|lexer|tokens|placeholders|parser)\.ts$/.test(
          module,
        ),
      ),
    ).toEqual([]);
  });

  it('prints the placeholders of raw text from the record, with marks, positions and renames', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const sql = "f({low:Int64}, '{not:String}', { high : Array(String) }, {qp1:String}) +";
    const text = encodeAST(new ASTWriter(kept), { raw: { sql } });
    const map = encodeAST(new ASTWriter(kept), { raw: { sql: "SETTINGS x = {'k': 'v'}" } });
    const plain = encodeAST(new ASTWriter(kept), { raw: { sql: 'now()' } });
    const writer = new ASTWriter(run);
    const bound = writer.fragment((draft) => {
      const names = draft.list(4);
      draft.element(names, 0, draft.string('low'));
      draft.element(names, 1, draft.integer(0));
      draft.element(names, 2, draft.string('high'));
      draft.element(names, 3, draft.string('high_1'));
      return draft.binding(text, names);
    }, null);
    const statement = (root: ASTFragment) => ({
      root,
      regions: [run, kept],
      parameters: [5, 'x'],
    });
    expect({
      bound: printAST(statement(bound), LINE),
      written: printAST(statement(text), LINE),
      pretty: printAST(statement(bound), { pretty: true }).sql,
      map: printAST(statement(map), LINE),
      plain: printAST(statement(plain), LINE),
      decoded: decodeAST(text, [kept]),
    }).toEqual({
      bound: {
        sql: "f({qp0:Int64}, '{not:String}', {high_1:Array(String)}, {qp1:String}) +",
        parameters: { qp0: 5, qp1: 'x' },
        positions: { qp0: 0, qp1: 1 },
        placeholders: [
          { name: 'qp0', type: 'Int64', start: 2, end: 13 },
          { name: 'high_1', type: 'Array(String)', start: 31, end: 53 },
          { name: 'qp1', type: 'String', start: 55, end: 67 },
        ],
      },
      written: {
        sql,
        parameters: { qp1: 'x' },
        positions: { qp1: 1 },
        placeholders: [
          { name: 'low', type: 'Int64', start: 2, end: 13 },
          { name: 'high', type: 'Array(String)', start: 31, end: 55 },
          { name: 'qp1', type: 'String', start: 57, end: 69 },
        ],
      },
      pretty: "f({qp0:Int64}, '{not:String}', {high_1:Array(String)}, {qp1:String}) +",
      // A brace in which the writer's scan found no placeholder: the placeholders are not recorded.
      map: { sql: "SETTINGS x = {'k': 'v'}", parameters: {}, positions: {} },
      plain: { sql: 'now()', parameters: {}, positions: {}, placeholders: [] },
      decoded: { raw: { sql } },
    });
  });

  it('returns the placeholders with their offsets and the values of the names that the root binds', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const root = encodeAST(
      writer,
      parse('SELECT a FROM {db:Identifier}.t WHERE a IN ({low:Int64}) AND b = {text:String}'),
    );
    expect(
      printAST(boundStatementAST(root, region, [region], { low: 5, text: 'x' }), LINE),
    ).toEqual({
      sql: 'SELECT a FROM {db:Identifier}.t WHERE a IN ({qp0:Int64}) AND b = {qp1:String}',
      parameters: { qp0: 5, qp1: 'x' },
      positions: { qp0: 0, qp1: 1 },
      placeholders: [
        { name: 'db', type: 'Identifier', start: 14, end: 29 },
        { name: 'qp0', type: 'Int64', start: 44, end: 55 },
        { name: 'qp1', type: 'String', start: 65, end: 77 },
      ],
    });
  });

  it('names a parameter record and a bound name by position', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const text = encodeAST(
      new ASTWriter(kept),
      parseExpression('a > {low:Int64} AND b = {free:String}'),
    );
    const root = new ASTWriter(run).fragment((writer) => {
      const names = writer.list(2);
      writer.element(names, 0, writer.string('low'));
      writer.element(names, 1, writer.integer(1));
      const args = writer.list(2);
      writer.element(args, 0, writer.binding(text, names));
      writer.element(args, 1, writer.parameter(0, 'Float64', true));
      const call = writer.record(AST_TAG.call, 0b111);
      writer.put(call, CALL.name, writer.string('and'));
      writer.put(call, CALL.args, args);
      writer.put(call, CALL.operator, writer.boolean(true));
      return call;
    }, null);
    expect(printAST({ root, regions: [run, kept], parameters: [1.5, 7] }, LINE)).toEqual({
      sql: '(a > {qp1:Int64} AND b = {free:String}) AND {qp0:Float64}',
      parameters: { qp0: 1.5, qp1: 7 },
      positions: { qp0: 0, qp1: 1 },
      placeholders: [
        { name: 'qp1', type: 'Int64', start: 5, end: 16 },
        { name: 'free', type: 'String', start: 25, end: 38 },
        { name: 'qp0', type: 'Float64', start: 44, end: 57 },
      ],
    });
  });

  it('prints a parameter record that says so as the literal of the value at its position, with no placeholder', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const tuple = encodeAST(new ASTWriter(kept), parseExpression('t'));
    const call = (writer: ASTWriter, name: string, operator: boolean, args: number[]) => {
      const list = writer.list(args.length);
      args.forEach((word, index) => writer.element(list, index, word));
      const record = writer.record(AST_TAG.call, 0b111);
      writer.put(record, CALL.name, writer.string(name));
      writer.put(record, CALL.args, list);
      writer.put(record, CALL.operator, writer.boolean(operator));
      return record;
    };
    const root = new ASTWriter(run).fragment(
      (writer) =>
        call(writer, 'f', false, [
          writer.literalParameter(0, 'Float64'),
          writer.literalParameter(1, 'String'),
          writer.literalParameter(2, 'Bool'),
          writer.parameter(3, 'Int64', false),
          // The operator form of `tupleElement` reads the record as the literal it prints.
          call(writer, 'tupleElement', true, [
            writer.reference(tuple),
            writer.literalParameter(4, 'Float64'),
          ]),
          call(writer, 'tupleElement', true, [
            writer.reference(tuple),
            writer.literalParameter(5, 'String'),
          ]),
          call(writer, 'tupleElement', true, [
            writer.reference(tuple),
            writer.literalParameter(1, 'String'),
          ]),
        ]),
      null,
    );
    const print = (parameters: unknown[]) =>
      printAST({ root, regions: [run, kept], parameters }, LINE);
    const refused = (parameters: unknown[]) => {
      try {
        return print(parameters).sql;
      } catch (error) {
        return ASTLiteralValueError.is(error) ? { position: error.position } : String(error);
      }
    };
    expect({
      printed: print(['1.5', "it's", true, 7, '2', 'name']),
      otherValues: print(['9007199254740993', 'a\\b {x:Int64}', false, 8, '1', 'other']).sql,
      withoutValues: refused([]),
      // A number that is not the text of a literal has no text to print.
      numberValue: refused([1.5, "it's", true, 7, '2', 'name']),
    }).toEqual({
      printed: {
        sql: "f(1.5, 'it\\'s', true, {qp3:Int64}, t.2, t.name, tupleElement(t, 'it\\'s'))",
        parameters: { qp3: 7 },
        positions: { qp3: 3 },
        placeholders: [{ name: 'qp3', type: 'Int64', start: 22, end: 33 }],
      },
      otherValues:
        "f(9007199254740993, 'a\\\\b {x:Int64}', false, {qp3:Int64}, t.1, t.other, tupleElement(t, 'a\\\\b {x:Int64}'))",
      withoutValues: { position: 0 },
      numberValue: { position: 0 },
    });
  });
});
