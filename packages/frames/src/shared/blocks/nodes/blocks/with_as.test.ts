import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import {
  asSchema,
  resolveAs,
  type As,
} from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';

type Out = 'visible' | 'selected' | 'all';
const OUTPUTS = ['visible', 'selected', 'all'] as const;

const resolved = (as: As<Out>) => Object.fromEntries([...resolveAs(as, 'selected')].sort());

describe('resolveAs', () => {
  test('bare string publishes the primary output under that key', () => {
    expect(resolved('current')).toEqual({ selected: 'current' });
  });

  test('list publishes each output under its own name', () => {
    expect(resolved(['visible', 'selected'])).toEqual({ selected: 'selected', visible: 'visible' });
  });

  test('record renames output to context key', () => {
    expect(resolved({ visible: 'visible_rows', selected: 'selected_row' })).toEqual({
      selected: 'selected_row',
      visible: 'visible_rows',
    });
  });

  test('mixed list combines identity and rename entries', () => {
    expect(resolved(['visible', { selected: 'selected_row' }])).toEqual({
      selected: 'selected_row',
      visible: 'visible',
    });
  });

  test('later entry wins on a duplicate output', () => {
    expect(resolved([{ selected: 'a' }, { selected: 'b' }])).toEqual({ selected: 'b' });
  });
});

describe('asSchema', () => {
  const schema = ts.def('Test', asSchema(OUTPUTS));
  const validator = createValidatorFromSchema(schema, { $id: 'Test' });
  const isValid = (value: unknown) => validator.validate(value).valid;

  test('accepts every valid form', () => {
    expect(isValid('current')).toBe(true);
    expect(isValid(['visible', 'selected'])).toBe(true);
    expect(isValid({ selected: 'selected_row' })).toBe(true);
    expect(isValid(['visible', { selected: 'selected_row' }])).toBe(true);
  });

  test('rejects an unknown output name in a list', () => {
    expect(isValid(['visbile'])).toBe(false);
  });

  test('rejects an unknown output name as a record key', () => {
    expect(isValid({ visbile: 'x' })).toBe(false);
  });

  test('rejects a non-string context key', () => {
    expect(isValid({ selected: 1 })).toBe(false);
  });
});
