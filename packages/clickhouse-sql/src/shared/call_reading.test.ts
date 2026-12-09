import { describe, expect, it } from 'vitest';
import { SELECT, SELECT_DISTINCT } from '../../artifacts/ast_tags.ts';
import {
  aggregateSpelling,
  aggregatesStar,
  binaryOperatorFunction,
  coalesceCall,
  combinedAggregateName,
  conditionalCall,
  functionOfBinaryOperator,
  isNegatedOperatorFunction,
  isVariadicBinaryFunction,
  negatableOperatorFunction,
  omitsStarArgument,
  operatorCall,
  operatorOfBinaryFunction,
  simpleCaseCall,
  SUBSCRIPT_FUNCTION,
  UNSHAPED_SELECT_CLAUSES,
} from './call_reading.ts';

/** The reading of each `name/count` call by `read`, with `-` for a call it does not read. */
function readings(
  read: (name: string, count: number) => string | undefined,
  calls: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    calls.map((call) => {
      const [name, count] = call.split('/');
      return [call, read(name!, Number(count)) ?? '-'];
    }),
  );
}

describe('binaryOperatorFunction', () => {
  it('reads a binary function with two arguments, and `and` and `or` with more', () => {
    expect(
      readings(binaryOperatorFunction, [
        'plus/2',
        'plus/1',
        'plus/3',
        'equals/2',
        'isNotDistinctFrom/2',
        'and/2',
        'and/3',
        'or/4',
        'or/1',
        'Plus/2',
        'xor/2',
      ]),
    ).toEqual({
      'plus/2': 'plus',
      'plus/1': '-',
      'plus/3': '-',
      'equals/2': 'equals',
      'isNotDistinctFrom/2': 'isNotDistinctFrom',
      'and/2': 'and',
      'and/3': 'and',
      'or/4': 'or',
      'or/1': '-',
      'Plus/2': '-',
      'xor/2': '-',
    });
  });
});

describe('functionOfBinaryOperator', () => {
  it('spells each binary operator by the function that reads as that operator', () => {
    const operators = [
      'add',
      'subtract',
      'multiply',
      'divide',
      'concatenate',
      'equal',
      'not_equal',
      'less_than',
      'less_than_or_equal',
      'greater_than',
      'greater_than_or_equal',
      'is_distinct_from',
      'is_not_distinct_from',
      'and',
      'or',
      'modulo',
    ];
    expect(
      Object.fromEntries(
        operators.map((operator) => {
          const spelled = functionOfBinaryOperator(operator);
          const read = spelled === undefined ? undefined : binaryOperatorFunction(spelled, 2);
          return [
            operator,
            {
              spelled: spelled ?? '-',
              // The function reads back as the operator it spells.
              read: read === undefined ? '-' : operatorOfBinaryFunction(read),
              variadic: spelled !== undefined && isVariadicBinaryFunction(spelled),
            },
          ];
        }),
      ),
    ).toEqual({
      add: { spelled: 'plus', read: 'add', variadic: false },
      subtract: { spelled: 'minus', read: 'subtract', variadic: false },
      multiply: { spelled: 'multiply', read: 'multiply', variadic: false },
      divide: { spelled: 'divide', read: 'divide', variadic: false },
      concatenate: { spelled: 'concat', read: 'concatenate', variadic: false },
      equal: { spelled: 'equals', read: 'equal', variadic: false },
      not_equal: { spelled: 'notEquals', read: 'not_equal', variadic: false },
      less_than: { spelled: 'less', read: 'less_than', variadic: false },
      less_than_or_equal: { spelled: 'lessOrEquals', read: 'less_than_or_equal', variadic: false },
      greater_than: { spelled: 'greater', read: 'greater_than', variadic: false },
      greater_than_or_equal: {
        spelled: 'greaterOrEquals',
        read: 'greater_than_or_equal',
        variadic: false,
      },
      is_distinct_from: { spelled: 'isDistinctFrom', read: 'is_distinct_from', variadic: false },
      is_not_distinct_from: {
        spelled: 'isNotDistinctFrom',
        read: 'is_not_distinct_from',
        variadic: false,
      },
      and: { spelled: 'and', read: 'and', variadic: true },
      or: { spelled: 'or', read: 'or', variadic: true },
      modulo: { spelled: '-', read: '-', variadic: false },
    });
  });
});

describe('operatorCall', () => {
  it('reads each operator function by its name and its argument count', () => {
    expect(
      readings(operatorCall, [
        'not/1',
        'not/2',
        'NOT/1',
        'negate/1',
        'in/2',
        'notIn/2',
        'in/1',
        'like/2',
        'notLike/2',
        'ilike/2',
        'isNull/1',
        'ISNULL/1',
        'isNotNull/1',
        'ISNOTNULL/1',
        'isNull/2',
        'arrayElement/2',
        'arrayElement/3',
        'exists/1',
        'exists/2',
      ]),
    ).toEqual({
      'not/1': 'not',
      'not/2': '-',
      'NOT/1': '-',
      'negate/1': 'negate',
      'in/2': 'in',
      'notIn/2': 'in',
      'in/1': '-',
      'like/2': 'like',
      'notLike/2': 'like',
      'ilike/2': '-',
      'isNull/1': 'is_null',
      'ISNULL/1': 'is_null',
      'isNotNull/1': 'is_null',
      'ISNOTNULL/1': '-',
      'isNull/2': '-',
      'arrayElement/2': 'subscript',
      'arrayElement/3': '-',
      'exists/1': 'exists',
      'exists/2': '-',
    });
  });

  it('names the negated functions', () => {
    expect(
      ['in', 'notIn', 'like', 'notLike', 'isNull', 'isNotNull', 'not'].filter(
        isNegatedOperatorFunction,
      ),
    ).toEqual(['notIn', 'notLike', 'isNotNull']);
  });

  it('reads back the function that spells an operator and its negation', () => {
    const spellings = (['in', 'like', 'is_null'] as const).flatMap((operator) =>
      [false, true].map((negated) => {
        const name = negatableOperatorFunction(operator, negated);
        const count = operator === 'is_null' ? 1 : 2;
        return {
          name,
          read: operatorCall(name, count) === operator,
          negationRead: isNegatedOperatorFunction(name) === negated,
        };
      }),
    );
    expect({
      spellings,
      subscript: operatorCall(SUBSCRIPT_FUNCTION, 2),
    }).toEqual({
      spellings: ['in', 'notIn', 'like', 'notLike', 'isNull', 'isNotNull'].map((name) => ({
        name,
        read: true,
        negationRead: true,
      })),
      subscript: 'subscript',
    });
  });
});

describe('coalesceCall', () => {
  it('reads a plain coalesce, refuses a modified one and leaves a windowed one a call', () => {
    expect({
      plain: coalesceCall('coalesce', false, false),
      upper: coalesceCall('COALESCE', false, false),
      modified: coalesceCall('coalesce', true, false),
      modifiedWindowed: coalesceCall('coalesce', true, true),
      windowed: coalesceCall('coalesce', false, true),
      other: coalesceCall('ifNull', false, false),
    }).toEqual({
      plain: 'coalesce',
      upper: 'coalesce',
      modified: 'unreadable',
      modifiedWindowed: 'unreadable',
      windowed: undefined,
      other: undefined,
    });
  });
});

describe('conditionalCall', () => {
  it('reads the conditional functions with the argument counts of their shapes', () => {
    expect(
      readings(conditionalCall, [
        'if/3',
        'IF/3',
        'if/2',
        'multiIf/3',
        'multiIf/5',
        'multiIf/4',
        'multiIf/1',
        'multiif/3',
        'ifNull/2',
        'IFNULL/2',
        'ifNull/3',
        'caseWithExpression/4',
      ]),
    ).toEqual({
      'if/3': 'if',
      'IF/3': 'if',
      'if/2': '-',
      'multiIf/3': 'multi_if',
      'multiIf/5': 'multi_if',
      'multiIf/4': '-',
      'multiIf/1': '-',
      'multiif/3': '-',
      'ifNull/2': 'if_null',
      'IFNULL/2': 'if_null',
      'ifNull/3': '-',
      'caseWithExpression/4': '-',
    });
  });
});

describe('simpleCaseCall', () => {
  it('reads `caseWithExpression` with an operand, pairs and an else', () => {
    expect(
      readings(
        (name, count) => (simpleCaseCall(name, count) ? 'simple_case' : undefined),
        [
          'caseWithExpression/4',
          'caseWithExpression/6',
          'caseWithExpression/5',
          'caseWithExpression/2',
          'casewithexpression/4',
          'multiIf/4',
        ],
      ),
    ).toEqual({
      'caseWithExpression/4': 'simple_case',
      'caseWithExpression/6': 'simple_case',
      'caseWithExpression/5': '-',
      'caseWithExpression/2': '-',
      'casewithexpression/4': '-',
      'multiIf/4': '-',
    });
  });
});

describe('aggregateSpelling', () => {
  function spelling(name: string, total: number) {
    return aggregateSpelling(name, total, { name: '', filtered: false, distinct: false, count: 0 });
  }

  it('peels a trailing `If` and then `Distinct` when the arguments allow it', () => {
    expect({
      'sum/1': spelling('sum', 1),
      'sumIf/2': spelling('sumIf', 2),
      'sumIf/0': spelling('sumIf', 0),
      'countIf/1': spelling('countIf', 1),
      'uniqDistinct/1': spelling('uniqDistinct', 1),
      'sumDistinctIf/2': spelling('sumDistinctIf', 2),
      'sumDistinctIf/1': spelling('sumDistinctIf', 1),
      'avgIfOrDefault/2': spelling('avgIfOrDefault', 2),
    }).toEqual({
      'sum/1': { name: 'sum', filtered: false, distinct: false, count: 1 },
      'sumIf/2': { name: 'sum', filtered: true, distinct: false, count: 1 },
      'sumIf/0': { name: 'sumIf', filtered: false, distinct: false, count: 0 },
      'countIf/1': { name: 'count', filtered: true, distinct: false, count: 0 },
      'uniqDistinct/1': { name: 'uniq', filtered: false, distinct: true, count: 1 },
      'sumDistinctIf/2': { name: 'sum', filtered: true, distinct: true, count: 1 },
      'sumDistinctIf/1': { name: 'sumDistinct', filtered: true, distinct: false, count: 0 },
      'avgIfOrDefault/2': { name: 'avgIfOrDefault', filtered: false, distinct: false, count: 2 },
    });
  });

  it('reads back the name that spells an aggregate with `DISTINCT` and a filter', () => {
    const cases = [
      { distinct: false, filtered: false },
      { distinct: true, filtered: false },
      { distinct: false, filtered: true },
      { distinct: true, filtered: true },
    ];
    expect(
      cases.map(({ distinct, filtered }) => {
        const name = combinedAggregateName('sum', distinct, filtered);
        // One argument, and the condition of a filter after it.
        return { name, read: spelling(name, filtered ? 2 : 1) };
      }),
    ).toEqual([
      { name: 'sum', read: { name: 'sum', filtered: false, distinct: false, count: 1 } },
      { name: 'sumDistinct', read: { name: 'sum', filtered: false, distinct: true, count: 1 } },
      { name: 'sumIf', read: { name: 'sum', filtered: true, distinct: false, count: 1 } },
      { name: 'sumDistinctIf', read: { name: 'sum', filtered: true, distinct: true, count: 1 } },
    ]);
  });

  it('writes the reading into the given object', () => {
    const into = { name: 'max', filtered: true, distinct: true, count: 7 };
    expect(aggregateSpelling('sum', 1, into)).toBe(into);
    expect(into).toEqual({ name: 'sum', filtered: false, distinct: false, count: 1 });
  });
});

describe('aggregatesStar', () => {
  it('reads a star count that is spelled without its argument as a count over a star', () => {
    expect(
      ['count', 'COUNT', 'uniq', 'sum'].map((name) => ({
        name,
        omitted: omitsStarArgument(name),
        // An aggregate that keeps the star reads over it through the star argument.
        read: aggregatesStar(name, omitsStarArgument(name) ? 0 : 1, !omitsStarArgument(name)),
      })),
    ).toEqual([
      { name: 'count', omitted: true, read: true },
      { name: 'COUNT', omitted: true, read: true },
      { name: 'uniq', omitted: false, read: true },
      { name: 'sum', omitted: false, read: true },
    ]);
  });

  it('reads `count()` and a star argument as one reading', () => {
    expect({
      'count()': aggregatesStar('count', 0, false),
      'COUNT()': aggregatesStar('COUNT', 0, false),
      'count(*)': aggregatesStar('count', 1, true),
      'count(a)': aggregatesStar('count', 1, false),
      'sum()': aggregatesStar('sum', 0, false),
      'uniq(*)': aggregatesStar('uniq', 1, true),
    }).toEqual({
      'count()': true,
      'COUNT()': true,
      'count(*)': true,
      'count(a)': false,
      'sum()': false,
      'uniq(*)': true,
    });
  });
});

describe('UNSHAPED_SELECT_CLAUSES', () => {
  it('names a field of the select record for every clause', () => {
    expect(
      UNSHAPED_SELECT_CLAUSES.map(({ kind, field, part }) => [
        kind,
        SELECT[field],
        part === null ? null : SELECT_DISTINCT[part],
      ]),
    ).toEqual([
      ['PREWHERE', SELECT.prewhere, null],
      ['QUALIFY', SELECT.qualify, null],
      ['LIMIT BY', SELECT.limit_by, null],
      ['SETTINGS', SELECT.settings, null],
      ['FORMAT', SELECT.format, null],
      ['INTO OUTFILE', SELECT.into_outfile, null],
      ['INTERPOLATE', SELECT.interpolate, null],
      ['DISTINCT ON', SELECT.distinct, SELECT_DISTINCT.on],
      ['WITH TOTALS', SELECT.with_totals, null],
      ['WITH CUBE', SELECT.with_cube, null],
      ['ORDER BY ALL', SELECT.order_by_all, null],
    ]);
  });
});
