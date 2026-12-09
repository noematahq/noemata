import { expect, test } from 'vitest';
import { alertConditionAttributes } from './record_attributes.ts';

test('conditions preserve comparator values and predicate text', () => {
  expect({
    comparator: alertConditionAttributes({ comparator: { outside: [1, 5] } }),
    predicate: alertConditionAttributes({ predicate: 'value > 10' }),
  }).toEqual({
    comparator: { 'alert.condition.outside': [1, 5] },
    predicate: { 'alert.condition': 'value > 10' },
  });
});
