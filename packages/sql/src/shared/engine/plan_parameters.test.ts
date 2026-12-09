import { describe, expect, it } from 'vitest';
import { integerValueType, scalarValueType } from '../plan/in_memory_type.ts';
import { PlanParameters } from './plan_parameters.ts';

describe('PlanParameters', () => {
  it('gives one execution parameter to each position in each form, in the order planning reads them', () => {
    const values = ['text', 7, 2.5];
    const parameters = new PlanParameters(values);
    const integer = integerValueType(64, true);
    const float = scalarValueType('number');
    const indexes = {
      text: parameters.index(0, 'text', null),
      integer: parameters.index(1, 7n, integer),
      // A second read of a position in the same form reads the same parameter.
      textAgain: parameters.index(0, 'text', null),
      integerAgain: parameters.index(1, 7n, integerValueType(64, true)),
      // The same position in another form is another parameter, with the value of that form.
      float: parameters.index(1, 7, float),
      count: parameters.index(1, 7, 'count'),
      untyped: parameters.index(1, 7, null),
      last: parameters.index(2, 2.5, float),
    };
    expect({ values: parameters.values, indexes, parameters: parameters.parameters() }).toEqual({
      values,
      indexes: {
        text: 0,
        integer: 1,
        textAgain: 0,
        integerAgain: 1,
        float: 2,
        count: 3,
        untyped: 4,
        last: 5,
      },
      parameters: ['text', 7n, 7, 7, 7, 2.5],
    });
  });

  it('holds no execution parameter before a read', () => {
    expect(new PlanParameters([1, 2]).parameters()).toEqual([]);
  });
});
