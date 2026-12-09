import { expect, it } from 'vitest';
import { inMemoryExecutionValue } from './in_memory_execution_value.ts';
import { inMemoryInstructionKey } from './in_memory_expression_identity.ts';
import { scalarValueType } from './in_memory_type.ts';
import type { InMemoryExpression } from './query_plan.ts';

const STRING = scalarValueType('string');

function instructionKey(expression: InMemoryExpression<number>): string {
  return inMemoryInstructionKey(expression, instructionKey);
}

it('holds a constant without the id of its node and a parameter with its index', () => {
  expect([
    inMemoryExecutionValue({ expression: { literal: { value: 'a', id: 7 } }, type: STRING }),
    inMemoryExecutionValue({ expression: { literal: { value: 'a', id: null } }, type: STRING }),
    inMemoryExecutionValue({
      expression: { literal: { value: 'a', id: null, parameter: 2 } },
      type: STRING,
    }),
    inMemoryExecutionValue({ expression: { column: { ref: 'a' } }, type: STRING }),
    inMemoryExecutionValue(undefined),
  ]).toEqual([
    { literal: { value: 'a', id: null } },
    { literal: { value: 'a', id: null } },
    { literal: { value: 'a', id: null, parameter: 2 } },
    undefined,
    undefined,
  ]);
});

it('gives equal constants of two nodes one instruction key', () => {
  const read = (id: number, value: string): InMemoryExpression<number> => ({
    list_slice: {
      source: { column: { ref: 0 } },
      offset: inMemoryExecutionValue({
        expression: { literal: { value, id } },
        type: STRING,
      })!,
    },
  });
  expect({
    equal: instructionKey(read(7, 'a')) === instructionKey(read(8, 'a')),
    other: instructionKey(read(7, 'a')) === instructionKey(read(7, 'b')),
  }).toEqual({ equal: true, other: false });
});
