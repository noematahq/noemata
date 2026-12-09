import { describe, expect, it, vi } from 'vitest';
import { columnFromArray, utf8 } from '@uwdata/flechette';
import type {
  InMemoryExpression,
  InMemoryLiteral,
  InMemoryQueryPlan,
  NumberTextStyle,
} from '@noemata/sql/plan/query_plan.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import * as jsonDocument from './in_memory_json_document.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import { InMemoryConversionError } from './in_memory_conversion_error.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';

const numbers: NumberTextStyle = {
  exponent_plus: true,
  nan: 'NaN',
  infinity: 'Infinity',
  negative_zero: '0',
};
const STRING = { value: { string: {} }, nullable: true } as const;
const document: InMemoryExpression<number> = { json_document: { source: { column: { ref: 0 } } } };

function text(key: string, unquote: boolean): InMemoryExpression<number> {
  return {
    json_text: { document, path: [{ literal: { value: key, id: null } }], unquote, numbers },
  };
}

/** A plan that computes `columns` over the single column of the table `t`. */
function plan(columns: Record<string, InMemoryExpression<number>>): InMemoryQueryPlan<number> {
  const outputs = Object.entries(columns);
  return {
    source: { external_table: { name: 't', alias: null } },
    operations: [
      {
        compute: {
          columns: outputs.map(([output, expression]) => ({ output, expression, type: STRING })),
        },
      },
      { project: { columns: outputs.map(([output], index) => ({ source: index + 1, output })) } },
    ],
  };
}

describe('JSON instructions', () => {
  it('parse a cell once for every reader of the same operand', () => {
    const parse = vi.spyOn(jsonDocument, 'parseJSONDocument');
    const table = Table.fromArrays({ d: ['{"a":"x","b":[1,2.0]}', 'not json', null] });
    const result = executeInMemoryPlan(
      // The worker receives a structured clone of the plan.
      structuredClone(plan({ a: text('a', true), b: text('b', false), c: text('c', false) })),
      new Map([['t', table]]),
      { parameters: [], program: null },
    );
    expect(result.toRecords()).toEqual([
      { a: 'x', b: '[1,2]', c: null },
      { a: null, b: null, c: null },
      { a: null, b: null, c: null },
    ]);
    expect(parse.mock.calls.map(([source]) => source)).toEqual([
      '{"a":"x","b":[1,2.0]}',
      'not json',
    ]);
  });

  it('print a double in the style the instruction carries', () => {
    const table = Table.fromArrays({ d: ['{"a":[1e300,-0.0,1e21,5]}'] });
    const records = (style: NumberTextStyle) =>
      executeInMemoryPlan(
        plan({
          a: {
            json_text: {
              document,
              path: [{ literal: { value: 'a', id: null } }],
              unquote: false,
              numbers: style,
            },
          },
        }),
        new Map([['t', table]]),
        { parameters: [], program: null },
      ).toRecords();
    expect([
      records(numbers),
      records({ ...numbers, exponent_plus: false, negative_zero: '-0' }),
    ]).toEqual([[{ a: '[1e+300,0,1e+21,5]' }], [{ a: '[1e300,-0,1e21,5]' }]]);
  });
});

describe('a JSON path with an execution parameter', () => {
  it('reads the key of each execution, and a missing or non-string key selects nothing', () => {
    const table = Table.fromArrays({ d: ['{"a":{"b":"x","c":"y"}}', '{"a":1}', null] });
    const program = new InMemoryPlanProgram();
    const expression: InMemoryExpression<number> = {
      json_text: {
        document,
        path: [{ literal: { value: 'a', id: 1 } }, { parameter: { index: 0 } }],
        unquote: true,
        numbers,
      },
    };
    const read = (key: InMemoryLiteral) =>
      program.run([key], () =>
        program.scope(table, (prepare) => {
          const prepared = prepare(expression);
          return [0, 1, 2].map((row) => prepared.read(row));
        }),
      );
    expect({ b: read('b'), c: read('c'), missing: read('z'), number: read(1n) }).toEqual({
      b: ['x', null, null],
      c: ['y', null, null],
      missing: [null, null, null],
      number: [null, null, null],
    });
  });
});

describe('json_integer and json_boolean', () => {
  const documents = ['1.9', '"17"', '"1e3"', '7', 'true', '"x"'];
  const values = (expression: InMemoryExpression<number>) => {
    return new InMemoryPlanProgram().scope(Table.fromArrays({ d: documents }), (prepare) => {
      const scope = prepare(expression);
      return documents.map((_, row) => scope.read(row));
    });
  };

  it('convert a double, a string and an integer only in the modes that allow it', () => {
    const integer = (doubles: 'truncate' | 'reject', strings: 'parse' | 'reject') =>
      values({ json_integer: { document, path: [], doubles, strings } });
    const boolean = (integers: 'nonzero' | 'reject') =>
      values({ json_boolean: { document, path: [], integers } });
    expect({
      lenient: integer('truncate', 'parse'),
      strict: integer('reject', 'reject'),
      nonzero: boolean('nonzero'),
      booleans: boolean('reject'),
    }).toEqual({
      lenient: [1n, 17n, 1000n, 7n, null, null],
      strict: [null, null, null, 7n, null, null],
      nonzero: [null, null, null, true, true, null],
      booleans: [null, null, null, null, true, null],
    });
  });

  it('raise for a string that spells NaN, which ClickHouse converts by CPU', () => {
    const read = (text: string, strings: 'parse' | 'reject') => () =>
      new InMemoryPlanProgram().scope(Table.fromArrays({ d: [JSON.stringify(text)] }), (prepare) =>
        prepare({ json_integer: { document, path: [], doubles: 'truncate', strings } }).read(0),
      );
    for (const text of ['nan', '-NaN', 'nan(1)']) {
      expect(read(text, 'parse')).toThrow(InMemoryConversionError);
    }
    expect([read('nanx', 'parse')(), read('nan', 'reject')()]).toEqual([null, null]);
  });
});

describe('json_array_text', () => {
  it('reads each element as json_text does and fills a NULL element', () => {
    const table = Table.fromArrays({ d: ['["s",1.50,null,[1, 2]]', '{"a":1}', 'not json'] });
    const read = (unquote: boolean, nullElement: string | null) => {
      return new InMemoryPlanProgram().scope(table, (prepare) => {
        const scope = prepare({
          json_array_text: { document, path: [], unquote, numbers, null_element: nullElement },
        });
        return [0, 1, 2].map((row) => scope.read(row));
      });
    };
    expect({ raw: read(false, null), values: read(true, null), filled: read(true, '') }).toEqual({
      raw: [['"s"', '1.5', 'null', '[1,2]'], null, null],
      values: [['s', '1.5', null, '[1,2]'], null, null],
      filled: [['s', '1.5', '', '[1,2]'], null, null],
    });
  });
});

describe('parseJSONDocument', () => {
  it('returns plain data that survives structuredClone', () => {
    const parsed = jsonDocument.parseJSONDocument(
      '{"int":18446744073709551615,"double":1.5,"wide":100000000000000000000,"k":[null,true],"k":"again"}',
    );
    expect(parsed).toEqual({
      keys: ['int', 'double', 'wide', 'k', 'k'],
      values: [18446744073709551615n, 1.5, '100000000000000000000', [null, true], 'again'],
    });
    expect(structuredClone(parsed)).toEqual(parsed);
  });

  it('rejects a surrogate without its pair', () => {
    const high = String.fromCharCode(0xd83d);
    const low = String.fromCharCode(0xde00);
    expect(
      [`"${high}"`, `"${low}"`, `"${high}${low}"`].map(jsonDocument.parseJSONDocument),
    ).toEqual([undefined, undefined, `${high}${low}`]);
  });
});

describe('a string column with the json codec', () => {
  it('is a string to the planner', () => {
    const table = Table.fromColumns([
      ['body', new Column(columnFromArray(['{"a":1}'], utf8()), { codec: 'json' })],
    ]);
    const schema = inMemorySchemas(new Map([['t', table]])).get('t')!;
    expect(Object.fromEntries(schema.scalar_types)).toEqual({ body: STRING });
  });
});
