import { describe, expect, it } from 'vitest';
import {
  integerValueType,
  scalarValueType,
  stringMapValueType,
  type InMemoryValueType,
} from '../in_memory_type.ts';
import { equalUnionType } from './typed_union.ts';

const INT32 = integerValueType(32, true);
const NULL = scalarValueType('null');
const LIST: InMemoryValueType = { value: { list: { element: INT32 } }, nullable: false };

describe('equalUnionType', () => {
  it.each([
    ['equal types', [INT32, INT32], INT32],
    ['a nullable arm', [INT32, integerValueType(32, true, true)], integerValueType(32, true, true)],
    ['an arm of NULL only', [NULL, INT32], integerValueType(32, true, true)],
    ['arms of NULL only', [NULL, NULL], NULL],
    ['equal lists', [LIST, { ...LIST }], LIST],
    [
      'equal maps',
      [stringMapValueType(false), stringMapValueType(false)],
      stringMapValueType(false),
    ],
  ] as const)('unifies %s', (_label, types, expected) => {
    expect(equalUnionType(types)).toEqual(expected);
  });

  it.each([
    ['a wider integer', [INT32, integerValueType(64, true)]],
    ['another signedness', [INT32, integerValueType(32, false)]],
    ['a float', [INT32, scalarValueType('number')]],
    ['a list beside NULL', [LIST, NULL]],
    ['maps of other value nullability', [stringMapValueType(false), stringMapValueType(true)]],
  ] as const)('refuses %s', (_label, types) => {
    expect(equalUnionType(types)).toBeUndefined();
  });
});
