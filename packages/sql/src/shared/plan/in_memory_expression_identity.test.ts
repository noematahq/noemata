import { expect, it, vi } from 'vitest';
import { KeyText } from '../key_text.ts';
import type { InMemoryExpression } from './query_plan.ts';
import {
  createInMemoryValueIdentity,
  inMemoryInstructionKey,
} from './in_memory_expression_identity.ts';
import { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import { scalarValueType } from './in_memory_type.ts';

/**
 * Counts the objects `work` hashes: the identity checks `Array.isArray` once
 * for each object it has no key for.
 */
function countHashes<T>(work: () => T): { result: T; hashes: number } {
  const isArray = vi.spyOn(Array, 'isArray');
  try {
    const result = work();
    return { result, hashes: isArray.mock.calls.length };
  } finally {
    isArray.mockRestore();
  }
}

it('ignores object property order while preserving structure and escaped strings', () => {
  const identify = createInMemoryValueIdentity();
  const left = { z: ['a,"b', '\\', '\n'], a: { value: 1n } };
  const right = { a: { value: 1n }, z: ['a,"b', '\\', '\n'] };
  expect(identify(left)).toBe(identify(right));
  const distinct = [
    {},
    { value: undefined },
    { value: null },
    { value: [1, 2] },
    { value: [2, 1] },
    { value: { 0: 1, 1: 2 } },
    { value: ['a', 'b'] },
    { value: ['a","b'] },
    { value: [undefined] },
    { value: [null] },
  ];
  expect(new Set(distinct.map(identify)).size).toBe(distinct.length);
  expect(identify(new Array(1))).toBe(identify([null]));
});

it('distinguishes scalar types, signed zeros, and arrays from objects', () => {
  const identify = createInMemoryValueIdentity();
  const values = [
    1,
    1n,
    '1',
    -1,
    -1n,
    0,
    -0,
    true,
    'true',
    false,
    null,
    'null',
    undefined,
    'undefined',
    '@',
    'é',
    'e',
    [],
    {},
    [[]],
    [{}],
    { a: [] },
    { a: {} },
  ];
  expect(new Set(values.map((value) => identify({ value }))).size).toBe(values.length);
  expect(identify({ value: 'é', '\u00e9': 1 })).toBe(identify({ é: 1, value: 'é' }));
  expect(identify([1, 2])).not.toBe(identify({ 0: 1, 1: 2 }));
});

it('writes each child object as its own key and hashes each object once', () => {
  const identify = createInMemoryValueIdentity();
  const child = { column: { ref: 0 } };
  const parent = { add: { left: child, right: child } };
  const first = countHashes(() => identify(parent));
  const again = countHashes(() => identify(parent));
  const fresh = countHashes(() => identify({ column: { ref: 0 } }));
  expect({
    hashes: first.hashes,
    again: again.result === first.result,
    childByContent: fresh.result === identify(child),
    rehashed: again.hashes + fresh.hashes,
    copy: identify(structuredClone(parent)) === first.result,
  }).toEqual({
    hashes: 4,
    again: true,
    childByContent: true,
    rehashed: 2,
    copy: true,
  });
});

it('keys a value by its content, whatever else an identity keyed before', () => {
  const first = createInMemoryValueIdentity();
  const second = createInMemoryValueIdentity();
  first({ column: { ref: 1 } });
  expect({
    key: first({ column: { ref: 0 } }),
    equal: first({ column: { ref: 0 } }) === second({ column: { ref: 0 } }),
  }).toEqual({ key: expect.stringMatching(/^[0-9a-f]{32}$/), equal: true });
});

it('writes a literal without its id', () => {
  const identify = createInMemoryValueIdentity();
  expect(identify({ literal: { value: 1, id: 3 } })).toBe(
    identify({ literal: { value: 1, id: null } }),
  );
});

/** The instruction key of `expression` with every operand keyed in turn. */
function instructionKey(expression: InMemoryExpression<number>): string {
  return inMemoryInstructionKey(expression, instructionKey);
}

it('keys equal instructions alike while preserving scalar and cast types', () => {
  const column: InMemoryExpression<number> = { column: { ref: 0 } };
  const cast: InMemoryExpression<number> = {
    cast: {
      nulls: 'propagate',
      expression: column,
      source_type: scalarValueType('number'),
      type: scalarValueType('bigint'),
    },
  };
  expect(instructionKey(cast)).toBe(instructionKey(structuredClone(cast)));
  expect(instructionKey(cast)).not.toBe(
    instructionKey({ cast: { ...cast.cast, source_type: scalarValueType('bigint') } }),
  );
  const values = [null, -0, 0, 0n, '0', false, NaN, Infinity, -Infinity];
  const literals = values.map((value) => instructionKey({ literal: { value, id: null } }));
  expect(new Set(literals).size).toBe(values.length);
});

it('keys a literal by the id of its node, and columns and parameters by position', () => {
  const expressions: InMemoryExpression<number>[] = [
    { literal: { value: 1, id: 7 } },
    { literal: { value: 1, id: 8 } },
    { literal: { value: 1, id: null } },
    { column: { ref: 1 } },
    { parameter: { index: 1 } },
  ];
  const keys = expressions.map(instructionKey);
  expect({
    keys,
    sameNode: instructionKey({ literal: { value: 2, id: 7 } }) === keys[0],
  }).toEqual({ keys: ['@7', '@8', '=n1', '$1', '?1'], sameNode: true });
});

it('keys a fragment use by the id of its code and its arguments without hashing', () => {
  const body: InMemoryExpression<number> = {
    add: {
      left: { column: { ref: 0 } },
      right: { parameter: { index: 1 } },
      type: scalarValueType('number'),
    },
  };
  const code = new InMemoryFragmentCode(body, false, false);
  const other = new InMemoryFragmentCode(structuredClone(body), false, false);
  const use = (fragment: InMemoryFragmentCode, ref: number): InMemoryExpression<number> => ({
    fragment: {
      code: fragment,
      arguments: [{ column: { ref } }, { literal: { value: 1, id: 5 } }],
    },
  });
  const hash = vi.spyOn(KeyText.prototype, 'hashPayload');
  try {
    const key = instructionKey(use(code, 3));
    expect({
      key,
      equal: instructionKey(use(code, 3)) === key,
      otherArgument: instructionKey(use(code, 4)) === key,
      otherCode: instructionKey(use(other, 3)) === key,
      hashes: hash.mock.calls.length,
    }).toEqual({
      key: `&${code.id}($3,@5)`,
      equal: true,
      otherArgument: false,
      otherCode: false,
      hashes: 0,
    });
  } finally {
    hash.mockRestore();
  }
});

it('writes operands through the operand key and option fields by value', () => {
  const read: InMemoryExpression<number> = {
    json_text: {
      document: { json_document: { source: { column: { ref: 0 } } } },
      path: [{ literal: { value: 'a', id: null } }],
      unquote: true,
      numbers: { exponent_plus: true, nan: 'nan', infinity: 'inf', negative_zero: '-0' },
    },
  };
  const operands: string[] = [];
  const key = inMemoryInstructionKey(read, (operand) => {
    operands.push(Object.keys(operand)[0]!);
    return '#0';
  });
  expect({
    key,
    operands,
    otherPath:
      instructionKey({
        json_text: { ...read.json_text, path: [{ literal: { value: 'b', id: null } }] },
      }) === instructionKey(read),
  }).toEqual({
    key: 'json_text{document:#0;path:[{literal:{value:"a";id:z;};}];unquote:t;numbers:{exponent_plus:t;nan:"nan";infinity:"inf";negative_zero:"-0";};}',
    operands: ['json_document'],
    otherPath: false,
  });
});
