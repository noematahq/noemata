import { expect, it } from 'vitest';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { ClickHouseDialect } from '../dialect.ts';
import {
  fragmentPlannerView,
  parsedStatementAST,
  statementFragment,
} from '../testing/fragment_planner_views.ts';

const settings = new ClickHouseDialect().engineSettings;

interface ParameterView {
  parameter: { value: unknown; type: unknown };
}

/**
 * How the engine reads `{p:<type>}` with `value`: the value and the type of
 * the planned parameter, where `null` is the type of the value itself, or
 * the keyword of the refusal.
 */
function read(type: string, value: unknown): unknown {
  using region = createRegionOf(false, false);
  const sql = `SELECT {p:${type}} AS r FROM ext`;
  const view = fragmentPlannerView(
    parsedStatementAST(sql, statementFragment(sql, region), { p: value }),
    settings,
    new FragmentPrograms(),
  );
  if ('remote' in view) {
    return view.remote.keyword;
  }
  const { plan } = view as {
    plan: { query: { rows: { items: { computed: { expression: ParameterView } }[] } } };
  };
  const { parameter } = plan.query.rows.items[0]!.computed.expression;
  const type_ = parameter.type as { value: Record<string, unknown> } | null;
  return [
    typeof parameter.value === 'bigint' ? `${parameter.value}n` : parameter.value,
    type_ === null ? null : type_.value,
  ];
}

const FLOAT = { float: { bits: 64 } };

it('reads a parameter that the driver writes into the statement text as the literal of that text', () => {
  expect({
    float: {
      integer: read('Float64', 2),
      fraction: read('Float64', 2.5),
      negative: read('Float64', -3),
      zero: read('Float64', 0),
      negativeZero: read('Float64', -0),
      large: read('Float64', 5_000_000_000),
      wide: read('Float64', 2 ** 53 + 2),
      exponent: read('Float64', 1e21),
      bigint: read('Float64', 7n),
      wideBigint: read('Float64', 2n ** 64n + 1n),
      text: read('Float64', '2'),
      fractionText: read('Float64', '2.0'),
    },
    integer: {
      small: read('Int64', 5),
      negative: read('Int64', -5),
      sixteen: read('UInt8', 300),
      wide: read('UInt64', 2n ** 63n),
      text: read('Int32', '40000'),
    },
    string: read('String', 'x'),
    bool: read('Bool', true),
  }).toEqual({
    float: {
      // A number or a bigint of a float type is written as float text, a `Float64` whatever its
      // value is.
      integer: [2, FLOAT],
      fraction: [2.5, FLOAT],
      negative: [-3, FLOAT],
      zero: [0, FLOAT],
      negativeZero: [-0, FLOAT],
      large: [5_000_000_000, FLOAT],
      wide: [2 ** 53 + 2, FLOAT],
      exponent: [1e21, FLOAT],
      bigint: [7, FLOAT],
      wideBigint: [2 ** 64, FLOAT],
      // Number text is written as it is: integer text is an integer literal typed from its value.
      text: [2, null],
      fractionText: [2, FLOAT],
    },
    integer: {
      small: [5, null],
      negative: [-5, null],
      sixteen: [300, null],
      wide: ['9223372036854775808n', null],
      text: [40000, null],
    },
    string: ['x', null],
    bool: [true, null],
  });
});

it('reads a value that the driver sends as a query parameter with its declared type, or refuses it', () => {
  expect({
    notFinite: read('Float64', Number.POSITIVE_INFINITY),
    // Decimal text is written into the text as a number; other text, and a value of another kind, are not.
    signedText: read('Float64', '-3'),
    otherText: read('Int64', 'abc'),
    numberForString: read('String', 5),
    textForBool: read('Bool', 'true'),
    // An integer literal outside the 64-bit range does not plan.
    beyond: read('Float64', '18446744073709551616'),
  }).toEqual({
    notFinite: 'projection_item',
    signedText: [-3, null],
    otherText: 'projection_item',
    numberForString: 'projection_item',
    textForBool: 'projection_item',
    beyond: 'projection_item',
  });
});
