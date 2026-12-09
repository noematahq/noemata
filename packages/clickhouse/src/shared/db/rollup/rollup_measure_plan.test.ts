import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { print } from '@noemata/clickhouse-sql/print.ts';
import { scalarMeasure } from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import { tableShape } from '@noemata/frames/shared/view/measure/validate_measures.ts';
import { measureScalarNames } from '@noemata/frames/shared/view/measure/measure_requirements.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { packBindings } from '../../testing/pack_tables.ts';
import { conditionalForm, planAggregate, planRollupMeasure } from './rollup_measure_plan.ts';

it('reads every pack measure from a rollup through the scalars the raw lowering reserves', async () => {
  // A level that reads a rollup defines these scalars where a moved `IN` subquery can see them.
  // The subquery-level check refuses a CTE that names one, because the raw lowering reserves them.
  const { bindings } = await packBindings();
  const unreserved: string[] = [];
  for (const { binding, alias } of bindings) {
    const shape = tableShape(binding);
    for (const [name, scalar] of binding.scalars) {
      const measure = scalarMeasure(scalar);
      if (measure === undefined) {
        continue;
      }
      const planned = planRollupMeasure(testInterning.cached, name, binding);
      if ('refused' in planned) {
        continue;
      }
      const reserved = new Set(measureScalarNames(name, measure, shape));
      for (const read of planned.plan.read(new Map())) {
        if (!reserved.has(read.name)) {
          unreserved.push(`${alias}.${name}: ${read.name}`);
        }
      }
    }
  }
  expect(unreserved).toEqual([]);
});

it('reads an aggregate whose argument holds a scalar subquery with its own aggregates', () => {
  // `merge_backlog_growth` applies `any` to a scalar subquery with its own aggregate calls.
  const planned = planAggregate(
    testInterning.cached,
    'value',
    parseExpression(
      'any((SELECT mapFromArrays(groupArray(key), groupArray(parts)) FROM (SELECT name AS key, count() AS parts FROM system.parts GROUP BY key))[table]) / countIf(IsNewPart)',
    ),
    { scalars: new Map() },
  );
  if ('refused' in planned) {
    throw new Error(planned.refused);
  }
  expect({
    leaves: planned.plan.measure.leaves.map((leaf) => leaf.function),
    read: planned.plan.read(new Map()).map((read) => clickhouseDialect.render(read.expression).sql),
  }).toEqual({
    leaves: ['any', 'countIf'],
    read: ['anyMerge(value__0) / sum(value__1)'],
  });
});

it('refuses an aggregate evaluated as a window function', () => {
  expect(
    planAggregate(testInterning.cached, 'value', parseExpression('sum(Rows) OVER ()'), {
      scalars: new Map(),
    }),
  ).toEqual({
    refused: 'value evaluates a window function, which a rollup cannot store',
  });
});

it('keeps the aggregates of a subquery outside any aggregate call as written', () => {
  const planned = planAggregate(
    testInterning.cached,
    'value',
    parseExpression('countIf(IsNewPart) / (SELECT count() FROM system.parts WHERE active)'),
    { scalars: new Map() },
  );
  if ('refused' in planned) {
    throw new Error(planned.refused);
  }
  expect({
    leaves: planned.plan.measure.leaves.map((leaf) => leaf.function),
    read: planned.plan.read(new Map()).map((read) => clickhouseDialect.render(read.expression).sql),
  }).toEqual({
    leaves: ['countIf'],
    read: ['sum(value__0) / (SELECT count() FROM system.parts WHERE active)'],
  });
});

it('reads a conditional call without a FILTER clause from its form without the condition, and refuses one with the clause', () => {
  const condition = parseExpression("StatusCode = 'Error'");
  const filter = parseExpression('Duration > 100');
  const form = (call: Parameters<typeof conditionalForm>[0]) => {
    const read = conditionalForm(call);
    return read === undefined
      ? 'none'
      : { plain: print(read.plain), condition: print(read.condition) };
  };
  expect({
    conditional: form({ call: { name: 'countIf', args: [condition] } }),
    // ClickHouse rejects a FILTER clause on a call with the `If` combinator.
    filtered: form({ call: { name: 'countIf', args: [condition], filter } }),
  }).toEqual({
    conditional: { plain: 'count()', condition: "StatusCode = 'Error'" },
    filtered: 'none',
  });
});
