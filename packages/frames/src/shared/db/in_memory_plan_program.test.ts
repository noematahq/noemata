import { expect, it, vi } from 'vitest';
import { int32, int64, int8, uint64, uint8, utf8, type DataType } from '@uwdata/flechette';
import { KeyText } from '@noemata/sql/key_text.ts';
import { InMemoryFragmentCode } from '@noemata/sql/plan/in_memory_fragment_code.ts';
import type {
  InMemoryExpression,
  InMemoryLiteral,
  InMemoryScalar,
} from '@noemata/sql/plan/query_plan.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { Table } from '@noemata/table/table.ts';
import { InMemoryPlanProgram } from './in_memory_plan_program.ts';
import { InMemoryConversionError } from './in_memory_conversion_error.ts';

const single = Table.fromArrays({ v: [0] });

it('distinguishes exceptional numeric literals when sharing expressions', () => {
  const values = [NaN, Infinity, -Infinity, -0, 0, null, 0n];
  expect(
    new InMemoryPlanProgram().scope(single, (prepare) =>
      values.map((value) => prepare({ literal: { value, id: null } }).read(0)),
    ),
  ).toEqual(values);
});

it('evaluates throwing constants only when requested', () => {
  new InMemoryPlanProgram().scope(single, (prepare) => {
    const bad = prepare({
      cast: {
        nulls: 'propagate',
        expression: { literal: { value: Infinity, id: null } },
        source_type: scalarValueType('number', false),
        type: scalarValueType('bigint', false),
      },
    });
    const good = prepare({
      cast: {
        nulls: 'propagate',
        expression: { literal: { value: 1.5, id: null } },
        source_type: scalarValueType('number', false),
        type: scalarValueType('bigint', false),
      },
    });
    expect([bad.requiresEvaluation(), good.requiresEvaluation()]).toEqual([true, true]);
    expect(good.read(0)).toBe(1n);
    expect(good.requiresEvaluation()).toBe(false);
    expect(() => bad.read(0)).toThrow(InMemoryConversionError);
  });
});

it('shares nested row expressions and retains only the current row', () => {
  const table = Table.fromArrays({ v: [2, 4] }, { types: { v: int32() } });
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const reads = vi.spyOn(table.getChildAt(0)!.toArrow(), 'at');
  const values = new InMemoryPlanProgram().scope(table, (prepare) => {
    const doubled = prepare({
      add: { left: column, right: structuredClone(column), type: scalarValueType('number', false) },
    });
    return [doubled.read(0), doubled.read(0), doubled.read(1), doubled.read(0)];
  });
  expect(values).toEqual([4, 4, 8, 4]);
  expect(reads.mock.calls.map(([row]) => row)).toEqual([0, 1, 0]);
});

it('shares the uses of one code over equal arguments without hashing', () => {
  const code = new InMemoryFragmentCode(
    {
      add: {
        left: { column: { ref: 0 } },
        right: { column: { ref: 1 } },
        type: scalarValueType('number', false),
      },
    },
    false,
    false,
  );
  const use = (ref: number, value: number, id: number): InMemoryExpression<number> => ({
    fragment: { code, arguments: [{ column: { ref } }, { literal: { value, id } }] },
  });
  const hash = vi.spyOn(KeyText.prototype, 'hashPayload');
  try {
    const prepared = new InMemoryPlanProgram().scope(single, (prepare) =>
      [use(0, 1, 1), use(0, 1, 1), use(0, 1, 2), use(0, 2, 1)].map((expression) =>
        prepare(expression),
      ),
    );
    expect({
      sameNode: prepared[0] === prepared[1],
      sameValue: prepared[0] === prepared[2],
      otherValue: prepared[0] === prepared[3],
      hashes: hash.mock.calls.length,
    }).toEqual({ sameNode: true, sameValue: true, otherValue: false, hashes: 0 });
  } finally {
    hash.mockRestore();
  }
});

it('hoists constant subexpressions without evaluating an unchosen CASE branch', () => {
  const bad: InMemoryExpression<number> = {
    cast: {
      nulls: 'propagate',
      expression: { literal: { value: Infinity, id: null } },
      source_type: scalarValueType('number', false),
      type: scalarValueType('bigint', false),
    },
  };
  const value = new InMemoryPlanProgram().scope(single, (prepare) =>
    prepare({
      case: {
        operand: null,
        nulls_equal: false,
        branches: [{ when: { literal: { value: false, id: null } }, then: bad }],
        otherwise: { literal: { value: 3n, id: null } },
      },
    }).read(0),
  );
  expect(value).toBe(3n);
});

it('shares one prepared expression between operations of one execution', () => {
  const program = new InMemoryPlanProgram();
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const doubled: InMemoryExpression<number> = {
    add: { left: column, right: column, type: scalarValueType('number', false) },
  };
  const copy = structuredClone(doubled);
  const operation = (values: number[], expression: InMemoryExpression<number>) =>
    program.scope(Table.fromArrays({ v: values }, { types: { v: int32() } }), (prepare) => {
      const prepared = prepare(expression);
      return { prepared, prepare, reads: [prepared.read(0), prepared.read(1)] };
    });
  const { before, after } = program.run([], () => ({
    before: operation([1, 2], doubled),
    after: operation([5, 6], copy),
  }));
  const later = program.run([], () => operation([7, 8], copy));
  expect({
    compiled: after.prepared === before.prepared,
    keptForLaterExecutions: later.prepared === after.prepared,
    reads: [...before.reads, ...after.reads, ...later.reads],
  }).toEqual({ compiled: true, keptForLaterExecutions: true, reads: [2, 4, 10, 12, 14, 16] });
  expect(() => before.prepare(doubled)).toThrow('used after the scope ended');
});

it('drops the columns and values of an operation when the operation ends', () => {
  const program = new InMemoryPlanProgram();
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const prepared = program.scope(
    Table.fromArrays({ v: [3] }, { types: { v: int32() } }),
    (prepare) => {
      const read = prepare(column);
      expect(read.read(0)).toBe(3);
      return read;
    },
  );
  expect(() => prepared.read(0)).toThrow(TypeError);
});

it('releases table-operation parameters after success and failure', () => {
  const program = new InMemoryPlanProgram();
  expect(program.run([123], () => program.parameter(0))).toBe(123);
  expect(() => program.parameter(0)).toThrow('parameter 0');
  const failure = new Error('Operation failed');
  expect(() =>
    program.run([456], () => {
      expect(program.parameter(0)).toBe(456);
      throw failure;
    }),
  ).toThrow(failure);
  expect(() => program.parameter(0)).toThrow('parameter 0');
  expect(program.run([789], () => program.parameter(0))).toBe(789);
});

it('keeps no value of a finished execution and reads the next one', () => {
  const program = new InMemoryPlanProgram();
  const expression: InMemoryExpression<number> = {
    add: {
      left: { column: { ref: 0 } },
      right: { parameter: { index: 0 } },
      type: scalarValueType('number', false),
    },
  };
  const execute = (values: number[], parameter: number) =>
    program.run([parameter], () =>
      program.scope(Table.fromArrays({ v: values }, { types: { v: int32() } }), (prepare) => {
        const prepared = prepare(expression);
        return { prepared, read: prepared.read(0) };
      }),
    );
  const first = execute([1], 10);
  const next = execute([7], 20);
  expect({
    first: first.read,
    next: next.read,
    compiled: next.prepared === first.prepared,
  }).toEqual({ first: 11, next: 27, compiled: true });
  expect(() => program.run([], () => undefined)).toThrow(
    'reads parameter 0, which the execution does not supply',
  );
});

it('reads the rows and parameter values of each join execution', () => {
  const program = new InMemoryPlanProgram();
  // ON l.v + parameter = r.v, where r.v is the second column of the joined row.
  const predicate: InMemoryExpression<number> = {
    compare: {
      operator: 'equal',
      left: {
        add: {
          left: { column: { ref: 0 } },
          right: { parameter: { index: 0 } },
          type: scalarValueType('number', false),
        },
      },
      right: { column: { ref: 1 } },
      strings: 'utf8',
    },
  };
  const side = (values: number[]) => Table.fromArrays({ v: values }, { types: { v: int32() } });
  const matches = (shift: number, left: number[], right: number[]) =>
    program.run([shift], () =>
      program.join(predicate, side(left), side(right), (match) => {
        const pairs: [number, number][] = [];
        for (let l = 0; l < left.length; l += 1) {
          for (let r = 0; r < right.length; r += 1) {
            if (match!(l, r)) {
              pairs.push([l, r]);
            }
          }
        }
        return pairs;
      }),
    );
  expect({
    first: matches(1, [1, 2], [2, 3]),
    next: matches(10, [5], [3, 15]),
  }).toEqual({
    first: [
      [0, 0],
      [1, 1],
    ],
    next: [[0, 1]],
  });
});

/** An `in` item: a constant of the statement, or the execution parameter at `index`. */
type Item = { constant: InMemoryLiteral } | { parameter: number };

function itemExpression(item: Item): InMemoryExpression<number> {
  return 'constant' in item
    ? { literal: { value: item.constant, id: null } }
    : { parameter: { index: item.parameter } };
}

/** The `in` instruction over column 0 with `items`. */
function membership(
  items: readonly Item[],
  nulls: 'unknown' | 'propagate' | 'equal',
  negated = false,
): InMemoryExpression<number> {
  return {
    in: { expression: { column: { ref: 0 } }, items: items.map(itemExpression), nulls, negated },
  };
}

/** The value of `expression` at each row of a column of `values` of `type`, in one execution with `parameters`. */
function evaluated(
  program: InMemoryPlanProgram,
  expression: InMemoryExpression<number>,
  values: readonly InMemoryScalar[],
  type: DataType,
  parameters: readonly InMemoryLiteral[],
): InMemoryScalar[] {
  const table = Table.fromArrays({ v: [...values] }, { types: { v: type } });
  return program.run(parameters, () =>
    program.scope(table, (prepare) => {
      const prepared = prepare(expression);
      return values.map((_, row) => prepared.read(row));
    }),
  );
}

/** The results of `IN` over `values` with `items` as constants and with every item a parameter. */
function asConstantsAndParameters(
  values: readonly InMemoryScalar[],
  type: DataType,
  items: readonly InMemoryLiteral[],
  nulls: 'unknown' | 'propagate' | 'equal',
): { constants: InMemoryScalar[]; parameters: InMemoryScalar[] } {
  return {
    constants: evaluated(
      new InMemoryPlanProgram(),
      membership(
        items.map((constant) => ({ constant })),
        nulls,
      ),
      values,
      type,
      [],
    ),
    parameters: evaluated(
      new InMemoryPlanProgram(),
      membership(
        items.map((_, parameter) => ({ parameter })),
        nulls,
      ),
      values,
      type,
      items,
    ),
  };
}

it.each([
  { name: 'UInt8 44 IN (300)', values: [44], type: uint8(), items: [300], result: [false] },
  { name: 'UInt8 44 IN (300, 44)', values: [44], type: uint8(), items: [300, 44], result: [true] },
  { name: 'UInt8 255 IN (-1)', values: [255], type: uint8(), items: [-1], result: [false] },
  { name: 'Int8 -56 IN (200)', values: [-56], type: int8(), items: [200], result: [false] },
  {
    name: 'UInt64 18446744073709551615 IN (-1)',
    values: [18446744073709551615n],
    type: uint64(),
    items: [-1],
    result: [false],
  },
  {
    name: 'Int64 -1 IN (18446744073709551615)',
    values: [-1n],
    type: int64(),
    items: [18446744073709551615n],
    result: [false],
  },
  {
    name: 'Int64 IN items of narrower and 64-bit integers',
    values: [3n, 1n << 40n, 7n],
    type: int64(),
    items: [3, 1n << 40n],
    result: [true, true, false],
  },
])(
  'matches no value with an integer item outside the operand type: $name',
  ({ values, type, items, result }) => {
    expect(asConstantsAndParameters(values, type, items, 'propagate')).toEqual({
      constants: result,
      parameters: result,
    });
  },
);

it.each([
  { nulls: 'unknown', result: [true, null, null] },
  { nulls: 'propagate', result: [true, false, null] },
  { nulls: 'equal', result: [true, false, true] },
] as const)('reads NULL items with the $nulls NULL mode', ({ nulls, result }) => {
  expect(asConstantsAndParameters(['a', 'b', null], utf8(), ['a', null], nulls)).toEqual({
    constants: result,
    parameters: result,
  });
});

it('matches string items', () => {
  expect(
    asConstantsAndParameters(['a', 'b', '', 'c'], utf8(), ['a', '', 'c'], 'propagate'),
  ).toEqual({ constants: [true, false, true, true], parameters: [true, false, true, true] });
});

it('builds the members of parameter items once per execution, from the values of that execution', () => {
  const program = new InMemoryPlanProgram();
  const expression = membership(
    [{ constant: 1 }, { parameter: 0 }, { constant: 5 }, { parameter: 1 }],
    'propagate',
    true,
  );
  const values = [1, 2, 3, 4, 5];
  const execute = (parameters: InMemoryLiteral[]) => {
    const reads: number[] = [];
    const counted = new Proxy(parameters, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          reads.push(Number(key));
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    return { rows: evaluated(program, expression, values, int32(), counted), reads };
  };
  expect([execute([2, 3]), execute([4, null]), execute([2, 3])]).toEqual([
    { rows: [false, false, false, true, false], reads: [0, 1] },
    { rows: [false, true, true, false, false], reads: [0, 1] },
    { rows: [false, false, false, true, false], reads: [0, 1] },
  ]);
});

it('builds the members of fragment code items once per execution for each use', () => {
  const code = new InMemoryFragmentCode(
    {
      in: {
        expression: { column: { ref: 0 } },
        items: [{ parameter: { index: 1 } }, { parameter: { index: 2 } }],
        nulls: 'propagate',
        negated: false,
      },
    },
    false,
    false,
  );
  const use = (first: number, second: number): InMemoryExpression<number> => ({
    fragment: {
      code,
      arguments: [
        { column: { ref: 0 } },
        { parameter: { index: first } },
        { parameter: { index: second } },
      ],
    },
  });
  const program = new InMemoryPlanProgram();
  const table = Table.fromArrays({ v: [1, 2, 3, 4] }, { types: { v: int32() } });
  const execute = (parameters: InMemoryLiteral[]) =>
    program.run(parameters, () =>
      program.scope(table, (prepare) => {
        const uses = [prepare(use(0, 1)), prepare(use(2, 3))];
        return [0, 1, 2, 3].map((row) => uses.map((prepared) => prepared.read(row)));
      }),
    );
  expect([execute([1, 2, 3, 4]), execute([4, 4, 1, 1])]).toEqual([
    [
      [true, false],
      [true, false],
      [false, true],
      [false, true],
    ],
    [
      [false, true],
      [false, false],
      [false, false],
      [true, false],
    ],
  ]);
});
