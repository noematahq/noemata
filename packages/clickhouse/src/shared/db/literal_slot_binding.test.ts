import { describe, expect, it } from 'vitest';
import { CALL } from '@noemata/clickhouse-sql/artifacts/ast_tags.ts';
import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { fragmentPlannerView } from '@noemata/clickhouse-sql/testing/fragment_planner_views.ts';
import { stringValue } from '@noemata/clickhouse-sql/text.ts';
import { ASTReader } from '@noemata/sql/ast/ast_reader.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { AST_PARAMETER, AST_PARAMETER_FIELDS, astPayload } from '@noemata/sql/ast/ast_words.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';

const u = q.uncached;

/**
 * Number texts of a literal slot value: an integer, a fraction, a negative
 * value, an integer above 2^53 and an exponent form.
 */
const NUMBERS = ['2', '0.5', '-3', '9007199254740993', '1e3'];

/** The statement `SELECT <item> FROM t`. */
function selectOf(item: QueryNode): QueryNode {
  return u.select({ items: [u.selectItem(item as QueryExpressionNode)], from: u.ident('t') });
}

/**
 * What a render of `node` holds and what the driver sends for it: the
 * engine binds a rendered statement with `DBDriver.bind` before it sends
 * (`create_db_engine.ts`), which is `bindStatement` for ClickHouse.
 */
function sent(node: QueryNode) {
  const rendered = clickhouseDialect.render(node);
  const { executable } = clickhouseSQLDriver.bind({
    sql: rendered.sql,
    parameters: rendered.parameters,
    placeholders: rendered.placeholders,
  });
  return {
    rendered: rendered.sql,
    values: rendered.parameters,
    sent: executable.sql,
    residual: executable.parameters,
  };
}

/** The SQL of `expression` at the root of a render. */
function atRoot(expression: QueryNode): string {
  return clickhouseDialect.render(expression).sql;
}

function listSlice(text: string): QueryExpressionNode {
  return u.macro({ list_slice: { source: u.ident('h'), offset: u.number(text) } });
}

describe('a number in a literal slot of a template that composes over a kept body', () => {
  it.each(NUMBERS)('sends list_slice with the offset %s as its own text', (text) => {
    const macro = listSlice(text);
    const result = sent(selectOf(macro));
    // The printer writes the value as its own text, so the render holds no
    // placeholder and no value for it, and the driver sends the printed text.
    expect({ ...result, atRoot: atRoot(macro) }).toEqual({
      rendered: `SELECT arraySlice(h, ${text}) FROM t`,
      values: undefined,
      sent: `SELECT arraySlice(h, ${text}) FROM t`,
      residual: undefined,
      atRoot: `arraySlice(h, ${text})`,
    });
  });

  const template = q.template(
    { value: 'expression', scale: 'number', label: 'string', flag: 'bool' },
    ({ value, scale, label, flag }, tq) =>
      tq.call('f', [tq.binary(value, { multiply: {} }, scale), label, flag]),
  );

  it.each(NUMBERS)(
    'sends an expression template with number, string and bool slots with %s as its own text',
    (text) => {
      const invocation = template.bind({
        value: u.ident('a'),
        scale: u.number(text),
        label: u.string('a\\b {x:Int64}'),
        flag: u.bool(true),
      });
      // The string value holds the text of a placeholder, which the driver does not bind.
      expect({ ...sent(selectOf(invocation)), atRoot: atRoot(invocation) }).toEqual({
        rendered: `SELECT f(a * ${text}, 'a\\\\b {x:Int64}', true) FROM t`,
        values: undefined,
        sent: `SELECT f(a * ${text}, 'a\\\\b {x:Int64}', true) FROM t`,
        residual: undefined,
        atRoot: `f(a * ${text}, 'a\\\\b {x:Int64}', true)`,
      });
    },
  );

  it('prints a quote of a string slot value with a backslash, as a string literal prints', () => {
    const invocation = template.bind({
      value: u.ident('a'),
      scale: u.number('2'),
      label: u.string("it's"),
      flag: u.bool(false),
    });
    // The printer writes the value with `quoteString`, as it writes a string
    // literal node, so an expression template sends `\'`.
    expect({ ...sent(selectOf(invocation)), atRoot: atRoot(invocation) }).toEqual({
      rendered: "SELECT f(a * 2, 'it\\'s', false) FROM t",
      values: undefined,
      sent: "SELECT f(a * 2, 'it\\'s', false) FROM t",
      residual: undefined,
      atRoot: "f(a * 2, 'it\\'s', false)",
    });
  });

  it('sends a quote of a string slot value of a statement template escaped as the printer writes it', () => {
    const labelled = q.template('select', { label: 'string' }, ({ label }, tq) =>
      tq.select({ items: [tq.selectItem(tq.call('f', [label]))], from: tq.ident('t') }),
    );
    const rendered = renderCompiledQuery(
      { node: labelled.bind({ label: u.string("it's") }), parameters: {}, interning: q.process },
      clickhouseDialect,
    );
    // The literal of a slot value prints in place, as a literal below a parent
    // does, and the printer escapes a quote with a backslash.
    expect(clickhouseSQLDriver.bind(rendered).executable.sql).toBe("SELECT f('it\\'s') FROM t");
  });

  /** The value that ClickHouse reads from the string literal that is the second argument of `f` in `sql`. */
  function labelValue(sql: string): string {
    const tree = parseExpression(sql) as { call: { args: ClickHouseExpression[] } };
    const label = tree.call.args[1]!;
    if (!('string' in label)) {
      throw new Error(`The second argument of ${sql} is not a string literal.`);
    }
    return stringValue(label);
  }

  it.each([
    { name: 'a backslash before a quote', value: "a\\'b", text: "f(a * 2, 'a\\\\\\'b', false)" },
    { name: 'a trailing backslash', value: 'ab\\', text: "f(a * 2, 'ab\\\\', false)" },
  ])('sends $name of a string slot value as text that reads as the value', ({ value, text }) => {
    const invocation = template.bind({
      value: u.ident('a'),
      scale: u.number('2'),
      label: u.string(value),
      flag: u.bool(false),
    });
    const result = sent(selectOf(invocation));
    // `quoteString` doubles a backslash before it writes the quote, so the
    // backslash of the value never escapes the quote that follows it, and a
    // trailing backslash never escapes the closing quote.
    expect({
      ...result,
      atRoot: atRoot(invocation),
      sentValue: labelValue(result.sent.slice('SELECT '.length, -' FROM t'.length)),
    }).toEqual({
      rendered: `SELECT ${text} FROM t`,
      values: undefined,
      sent: `SELECT ${text} FROM t`,
      residual: undefined,
      atRoot: text,
      sentValue: value,
    });
  });
});

describe('a literal in an expression slot of a macro', () => {
  const ts = u.ident('ts');
  const macros: Record<string, (text: string) => QueryNode> = {
    time_bucket: (text) => u.timeBucket(ts, u.interval(Number(text), 'minute'), u.string('UTC')),
    timerange: (text) => u.timerange(ts, u.number(text), u.number(text)),
    timestamp: (text) => u.timestamp(u.number(text), u.string('UTC')),
    epoch_millis: (text) => u.macro({ epoch_millis: { source: u.number(text) } }),
    from_epoch_millis: (text) => u.macro({ from_epoch_millis: { source: u.number(text) } }),
    iso_timestamp: (text) => u.macro({ iso_timestamp: { source: u.number(text) } }),
    sha256_hex: (text) => u.macro({ sha256_hex: { source: u.string(text) } }),
    encode_route_segment: (text) => u.macro({ encode_route_segment: { source: u.string(text) } }),
  };

  it.each(Object.keys(macros))('sends %s with its literal operands in place', (name) => {
    const texts = name === 'time_bucket' ? ['2'] : NUMBERS;
    for (const text of texts) {
      const macro = macros[name]!(text);
      // No slot of these macros has a literal kind, so no operand becomes a parameter.
      expect({ ...sent(selectOf(macro)), text }).toEqual({
        rendered: `SELECT ${atRoot(macro)} FROM t`,
        values: undefined,
        sent: `SELECT ${atRoot(macro)} FROM t`,
        residual: undefined,
        text,
      });
    }
  });
});

describe('a number in a literal slot of a statement template', () => {
  const template = q.template('select', { bound: 'number' }, ({ bound }, tq) =>
    tq.select({
      items: [tq.selectStar()],
      from: tq.ident('evaluation'),
      where: tq.binary(tq.ident('value'), { greater_than: {} }, bound),
    }),
  );

  it.each(NUMBERS)('sends the bound %s as its own text', (text) => {
    const node = template.bind({ bound: u.number(text) });
    const rendered = renderCompiledQuery(
      { node, parameters: {}, interning: q.process },
      clickhouseDialect,
    );
    const { executable } = clickhouseSQLDriver.bind(rendered);
    expect({ sent: executable.sql, residual: executable.parameters }).toEqual({
      sent: `SELECT * FROM evaluation WHERE value > ${text}`,
      residual: undefined,
    });
    // A direct render of a statement template prints the literal.
    expect(atRoot(node)).toBe(`SELECT * FROM evaluation WHERE value > ${text}`);
  });
});

describe('the text of a plan statement with literal slot values', () => {
  const template = q.template(
    'select',
    { bound: 'number', label: 'string', flag: 'bool' },
    ({ bound, label, flag }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.call('tupleElement', [tq.ident('pair'), label]))],
        from: tq.ident('t'),
        where: tq.binary(
          tq.binary(tq.ident('value'), { greater_than: {} }, bound),
          { and: {} },
          tq.binary(tq.ident('held'), { equal: {} }, flag),
        ),
      }),
  );

  /** The text that a plan reads for the statement with these values, and what the driver sends for it. */
  function planned(bound: string, label: string, flag: boolean) {
    using region = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(
      template.bind({ bound: u.number(bound), label: u.string(label), flag: u.bool(flag) }),
      { region, levels: false, parameters: undefined, interning: q.process },
    );
    const text = clickhouseDialect.print(composed);
    const parameters: Record<string, unknown> = {};
    for (const name in text.positions) {
      parameters[name] = composed.statement.parameters[text.positions[name]!];
    }
    const { executable } = clickhouseSQLDriver.bind({
      sql: text.sql,
      parameters,
      placeholders: text.placeholders,
    });
    return { text: text.sql, sent: executable.sql, residual: executable.parameters };
  }

  const TEXT =
    'SELECT tupleElement(pair, {qp1:String}) FROM t WHERE value > {qp0:Float64} AND held = {qp2:Bool}';

  it('prints one text for a positive and a negative number under a tighter operator', () => {
    const negated = q.template('select', { bound: 'number' }, ({ bound }, tq) =>
      tq.select({
        items: [
          tq.selectItem(
            tq.binary(
              tq.binary(tq.ident('delta'), { subtract: {} }, bound),
              { less_than: {} },
              tq.unary({ minus: {} }, bound),
            ),
          ),
        ],
        from: tq.ident('t'),
      }),
    );
    const sends = ['2', '-3'].map((bound) => {
      using region = ASTRegion.create(false);
      using composed = clickhouseDialect.ast(negated.bind({ bound: u.number(bound) }), {
        region,
        levels: false,
        parameters: undefined,
        interning: q.process,
      });
      const text = clickhouseDialect.print(composed);
      const parameters: Record<string, unknown> = {};
      for (const name in text.positions) {
        parameters[name] = composed.statement.parameters[text.positions[name]!];
      }
      const { executable } = clickhouseSQLDriver.bind({
        sql: text.sql,
        parameters,
        placeholders: text.placeholders,
      });
      return { text: text.sql, sent: executable.sql };
    });
    // The text holds no value, so the placeholder under the unary minus is
    // parenthesized for every value: `-{qp1:Float64}` would send `--3`.
    expect(sends).toEqual([
      {
        text: 'SELECT delta - {qp0:Float64} < -({qp0:Float64}) FROM t',
        sent: 'SELECT delta - 2 < -(2) FROM t',
      },
      {
        text: 'SELECT delta - {qp0:Float64} < -({qp0:Float64}) FROM t',
        sent: 'SELECT delta - -3 < -(-3) FROM t',
      },
    ]);
  });

  it.each([
    {
      bound: '2',
      label: 'a',
      flag: true,
      sent: "tupleElement(pair, 'a') FROM t WHERE value > 2 AND held = true",
    },
    {
      bound: '0.5',
      label: "it's",
      flag: false,
      sent: "tupleElement(pair, 'it''s') FROM t WHERE value > 0.5 AND held = false",
    },
    {
      bound: '1e3',
      label: 'a\\b',
      flag: true,
      sent: "tupleElement(pair, 'a\\\\b') FROM t WHERE value > 1e3 AND held = true",
    },
    {
      bound: '9007199254740993',
      label: 'x\n{y:Int64}',
      flag: true,
      sent: "tupleElement(pair, 'x\n{y:Int64}') FROM t WHERE value > 9007199254740993 AND held = true",
    },
  ])(
    'prints one text for $bound and $label, and the driver substitutes the values when it sends',
    ({ bound, label, flag, sent }) => {
      // The driver writes each value as the literal it binds as, so the database
      // types it as the literal, and a number keeps its text.
      expect(planned(bound, label, flag)).toEqual({
        text: TEXT,
        sent: `SELECT ${sent}`,
        residual: undefined,
      });
    },
  );
});

describe('what a planner reads of a number in a literal slot', () => {
  /** The `list_slice` offset as the fragment holds it: the fields of its parameter record, or `'in place'`. */
  function offsetRecord(text: string): unknown {
    using region = ASTRegion.create(false);
    using composed = clickhouseDialect.ast(u.call('g', [listSlice(text)]), {
      region,
      levels: false,
      parameters: undefined,
      interning: q.process,
    });
    const { statement } = composed;
    const reader = new ASTReader(statement.regions);
    const outer = reader.root(statement.root);
    const outerArgs = reader.elements(
      reader.region,
      reader.environment,
      reader.value(reader.region, astPayload(outer), reader.environment, CALL.args),
      [],
    );
    const slice = astPayload(outerArgs[1]!);
    const sliceArgs = reader.elements(
      reader.region,
      reader.environment,
      reader.value(outerArgs[0]!, slice, outerArgs[2]!, CALL.args),
      [],
    );
    const [operandRegion, word, environment] = sliceArgs.slice(3) as [number, number, number];
    const offset = astPayload(word);
    if (reader.tag(operandRegion, offset) !== AST_PARAMETER) {
      return 'in place';
    }
    const position = reader.integer(
      operandRegion,
      offset,
      environment,
      AST_PARAMETER_FIELDS.position,
    )!;
    return {
      value: statement.parameters[position],
      type: reader.string(operandRegion, offset, environment, AST_PARAMETER_FIELDS.type),
      float: reader.boolean(operandRegion, offset, environment, AST_PARAMETER_FIELDS.float),
      literal: reader.boolean(operandRegion, offset, environment, AST_PARAMETER_FIELDS.literal),
    };
  }

  it('writes a parameter record whose fields do not depend on the number', () => {
    // Every number has the declared type `Float64` and no `float` flag, so
    // the structure is one for every value; a planner types the literal from
    // the value. The `literal` flag says that the printer writes the value into the text.
    const record = (value: string) => ({ value, type: 'Float64', float: false, literal: true });
    expect(Object.fromEntries(NUMBERS.map((text) => [text, offsetRecord(text)]))).toEqual({
      '2': record('2'),
      '0.5': record('0.5'),
      '-3': record('-3'),
      '9007199254740993': record('9007199254740993'),
      '1e3': record('1e3'),
    });
  });

  /** The offset operand of the first `list_slice` call in `plan`, or `undefined` when it holds none. */
  function sliceOffset(plan: unknown): unknown {
    if (typeof plan !== 'object' || plan === null) {
      return undefined;
    }
    if ('apply' in plan) {
      const { op, arguments: operands } = plan.apply as { op: object; arguments: unknown[] };
      if ('list_slice' in op) {
        return operands[1];
      }
    }
    for (const value of Object.values(plan)) {
      const found = sliceOffset(value);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  it('plans the offset of list_slice as the literal that the printer writes', () => {
    // The planner over fragments reads the parameter record of the offset and
    // types its value as the literal of its text.
    const planned = Object.fromEntries(
      NUMBERS.map((text) => {
        const node = u.select({
          items: [u.aliasedSelectItem(u.selectItem(listSlice(text)), u.unqualifiedIdentifier('a'))],
          from: u.ident('ext'),
        });
        using region = ASTRegion.create(false);
        using composed = clickhouseDialect.ast(node, {
          region,
          levels: false,
          parameters: undefined,
          interning: q.process,
        });
        const view = fragmentPlannerView(
          composed.statement,
          clickhouseDialect.engineSettings,
          new FragmentPrograms(),
        );
        return [text, 'plan' in view ? sliceOffset(view.plan) : view.remote.keyword];
      }),
    );
    const float64 = { nullable: false, value: { float: { bits: 64 } } };
    // Every record is a parameter of the plan. Integer text has no type in the
    // plan; the typer reads it from the execution's value. Text with a fraction
    // or an exponent is a `Float64` whatever its value is.
    expect(planned).toEqual({
      '2': { parameter: { type: null, value: 2 } },
      '0.5': { parameter: { type: float64, value: 0.5 } },
      '-3': { parameter: { type: null, value: -3 } },
      '9007199254740993': { parameter: { type: null, value: 9007199254740993n } },
      '1e3': { parameter: { type: float64, value: 1000 } },
    });
  });
});
