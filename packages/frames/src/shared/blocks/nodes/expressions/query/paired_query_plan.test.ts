import { describe, expect, test } from 'vitest';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { QuerySelectItem } from '@noemata/sql/structured_query.ts';
import type { ExprPairedQueryInput } from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import { pairedQueryAliases, planPairedQuery, type PairedQueryStep } from './paired_query_plan.ts';
import {
  PairedQueryBackgroundAliasError,
  PairedQueryColumnCollisionError,
  PairedQueryDuplicateAliasError,
  PairedQueryTransformCompositionError,
} from './query_errors.ts';
import { walkQueryExpressions } from './resolve_query_expressions.ts';

/**
 * One line per sub-query: which grain and window it covers, what it selects,
 * and how its window is transformed. The point of the plan is *how many*
 * queries run and what each one asks for, so serialize exactly that.
 */
function serialize(steps: PairedQueryStep[]): string[] {
  return steps.map((step) => {
    const { type, value } = fromExternalVariant(step.query);
    const body = value as {
      select: QuerySelectItem[];
      resolution?: string;
      timerange?: { transform?: unknown };
    };
    const shift = body.timerange?.transform
      ? ` shift=${JSON.stringify(body.timerange.transform)}`
      : '';
    const resolution = body.resolution ? ` resolution=${body.resolution}` : '';
    return `${step.shifted ? 'background' : 'foreground'} ${type} select=${JSON.stringify(body.select)}${resolution}${shift}`;
  });
}

const base: ExprPairedQueryInput = {
  from: 'otel_traces',
  select: { Latency: 'quantile(0.95)(Duration)' },
  resolution: 'none',
};

describe('planPairedQuery', () => {
  test('no background: a single query', () => {
    expect(serialize(planPairedQuery(base, undefined, true))).toEqual([
      'foreground @expr/query select=[{"as":{"Latency":"quantile(0.95)(Duration)"}}]',
    ]);
  });

  // A `select` is a clause, not a map: a bare entry names itself (which is how
  // a view scalar is selected without restating it), a map entry names its
  // keys, and the two mix in one list.
  test('a select clause mixes bare names and aliased expressions', () => {
    const select = ['Cost', 'ErrorRate', { AvgDuration: 'avg(Duration)' }];
    expect(pairedQueryAliases(select)).toEqual(['Cost', 'ErrorRate', 'AvgDuration']);
    expect(serialize(planPairedQuery({ ...base, select }, undefined, true))).toEqual([
      'foreground @expr/query select=["Cost","ErrorRate",{"as":{"AvgDuration":"avg(Duration)"}}]',
    ]);
  });

  test('a lone entry needs no list', () => {
    expect(pairedQueryAliases('Cost')).toEqual(['Cost']);
    expect(serialize(planPairedQuery({ ...base, select: 'Cost' }, undefined, true))).toEqual([
      'foreground @expr/query select=["Cost"]',
    ]);
  });

  // A background is keyed by the foreground name it stands against, so it pairs
  // against a bare entry exactly as it does against an aliased one.
  test('a background pairs against a bare-named metric', () => {
    expect(
      serialize(
        planPairedQuery({ ...base, select: ['Cost'] }, { select: { Cost: 'count()' } }, true),
      ),
    ).toEqual(['foreground @expr/query select=["Cost",{"as":{"Cost__background":"count()"}}]']);
  });

  // Only expressible since `select` took a list; a pair is read back by name,
  // so a repeat would leave one of the two silently unpaired.
  test('the same output name twice is rejected', () => {
    expect(() =>
      planPairedQuery({ ...base, select: ['Cost', { Cost: 'sum(Value)' }] }, undefined, true),
    ).toThrow(PairedQueryDuplicateAliasError);
    expect(() => planPairedQuery({ ...base, select: ['Cost', 'Cost'] }, undefined, true)).toThrow(
      PairedQueryDuplicateAliasError,
    );
  });

  test('the reserved suffix is rejected on a bare entry too', () => {
    expect(() =>
      planPairedQuery({ ...base, select: ['Cost__background'] }, undefined, true),
    ).toThrow(PairedQueryColumnCollisionError);
  });

  // Naming a view scalar in a slot that demands output names means repeating
  // it (`{ "Cost": "Cost" }`). Emitting that as `Cost AS Cost` binds the name
  // twice at one level, which the compiler rejects — so it has to come out as
  // the bare reference. Its background twin keeps the alias form, because
  // `Cost__background` shadows nothing.
  test('an alias that repeats its own expression emits a bare reference', () => {
    expect(
      serialize(
        planPairedQuery(
          { ...base, select: { Cost: 'Cost', Spend: 'sum(Value)' } },
          undefined,
          true,
        ),
      ),
    ).toEqual(['foreground @expr/query select=["Cost",{"as":{"Spend":"sum(Value)"}}]']);

    expect(
      serialize(
        planPairedQuery({ ...base, select: { Cost: 'Cost' } }, { select: { Cost: 'Cost' } }, true),
      ),
    ).toEqual(['foreground @expr/query select=["Cost",{"as":{"Cost__background":"Cost"}}]']);
  });

  // Aliases live under `as`, so an output name spelling a value-expression key
  // needs no escaping: `identifier` is just a name there.
  test('an output name that spells a value-expression key aliases plainly', () => {
    expect(
      serialize(planPairedQuery({ ...base, select: { identifier: 'count()' } }, undefined, true)),
    ).toEqual(['foreground @expr/query select=[{"as":{"identifier":"count()"}}]']);
  });

  // A bucketed query always also runs the unbucketed window pass, so its metric
  // carries both grains in one column. The window reading is its own query,
  // never a rollup: `_time_grain` binds to the bucket width in the series pass.
  test('a resolution runs both the bucketed rows and the unbucketed window', () => {
    expect(serialize(planPairedQuery({ ...base, resolution: 'low' }, undefined, true))).toEqual([
      'foreground @expr/timeseries_query select=[{"as":{"Latency":"quantile(0.95)(Duration)"}}] resolution=low',
      'foreground @expr/query select=[{"as":{"Latency":"quantile(0.95)(Duration)"}}]',
    ]);
  });

  // A background over the same window is an extra column, not an extra query —
  // it rides in both grains' SELECTs.
  test('a `select` background folds into every grain', () => {
    const steps = planPairedQuery(
      { ...base, resolution: 'low' },
      {
        select: { Latency: 'quantile(0.5)(Duration)' },
      },
      true,
    );
    expect(serialize(steps)).toEqual([
      'foreground @expr/timeseries_query select=[{"as":{"Latency":"quantile(0.95)(Duration)"}},{"as":{"Latency__background":"quantile(0.5)(Duration)"}}] resolution=low',
      'foreground @expr/query select=[{"as":{"Latency":"quantile(0.95)(Duration)"}},{"as":{"Latency__background":"quantile(0.5)(Duration)"}}]',
    ]);
  });

  // The design's query count: 1 body × 2 grains × 2 windows.
  test('a `timerange` background over a bucketed query is four queries', () => {
    const steps = planPairedQuery(
      { ...base, resolution: 'low' },
      {
        timerange: { transform: { shift: 'previous_period' } },
      },
      true,
    );
    expect(
      steps.map((step) => `${step.shifted ? 'background' : 'foreground'}/${step.grain}`),
    ).toEqual(['foreground/rows', 'background/rows', 'foreground/window', 'background/window']);
  });

  // Unbucketed, the single row already is the window — no separate pass.
  test('an unbucketed query runs the rows grain alone', () => {
    expect(planPairedQuery(base, undefined, true).map((step) => step.grain)).toEqual(['rows']);
    expect(
      planPairedQuery(base, { timerange: { transform: { shift: 'previous_period' } } }, true).map(
        (step) => `${step.shifted ? 'background' : 'foreground'}/${step.grain}`,
      ),
    ).toEqual(['foreground/rows', 'background/rows']);
  });

  test("resolution 'none' stays unbucketed", () => {
    const steps = planPairedQuery(
      base,
      { timerange: { transform: { shift: 'previous_period' } } },
      true,
    );
    expect(serialize(steps).every((line) => !line.includes('resolution='))).toBe(true);
  });

  test('a background keyed by an alias the foreground does not select is rejected', () => {
    expect(() => planPairedQuery(base, { select: { Nope: 'count()' } }, true)).toThrow(
      PairedQueryBackgroundAliasError,
    );
  });

  // The schema reserves the suffix too, so an authored frame is caught offline;
  // this is the guard for a query assembled in code.
  test('a select alias claiming the reserved suffix is rejected', () => {
    expect(() =>
      planPairedQuery({ ...base, select: { Latency__background: 'count()' } }, undefined, true),
    ).toThrow(PairedQueryColumnCollisionError);
  });

  test('drops a `previous_period` background when the timerange has no comparison', () => {
    const steps = planPairedQuery(
      base,
      { timerange: { transform: { shift: 'previous_period' } } },
      false,
    );
    expect(steps.map((step) => step.shifted)).toEqual([false]);
  });

  test('a own transform plus a shifted background is rejected rather than silently dropped', () => {
    expect(() =>
      planPairedQuery(
        { ...base, timerange: { transform: { shift: { value: -1, unit: 'days' } } } },
        { timerange: { transform: { shift: 'previous_period' } } },
        true,
      ),
    ).toThrow(PairedQueryTransformCompositionError);
  });

  /**
   * The plan copies a background's transform into the shifted step verbatim, and
   * that step is an ordinary query whose own walk resolves its `timerange` — so
   * an expression there needs no handling of its own here.
   */
  test('carries an expression-valued background transform into the shifted step', () => {
    const transform = { '@expr/get_context': 'compare_to' };
    const steps = planPairedQuery(
      { ...base, resolution: 'none' },
      { timerange: { transform } },
      true,
    );

    const shifted = steps.find((step) => step.shifted)!;
    const { value } = fromExternalVariant(shifted.query);
    expect((value as { timerange?: unknown }).timerange).toEqual({ transform });

    const walk = walkQueryExpressions(shifted.query);
    expect(walk.valueExpressions.map((entry) => entry.expression)).toEqual([transform]);
    const rebuilt = fromExternalVariant(walk.reconstruct([{ shift: 'previous_week' }])).value;
    expect((rebuilt as { timerange?: unknown }).timerange).toEqual({
      transform: { shift: 'previous_week' },
    });
  });
});
