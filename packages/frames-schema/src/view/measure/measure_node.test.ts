import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { QueryMeasureNode } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { measureNode, viewMeasureOf, ViewMeasureDefinition } from './measure_node.ts';

/** Each operand of `measure`'s node as `pointer → SQL`. */
function operands(measure: ViewMeasure): Record<string, string> {
  const node = measureNode(testInterning.cached, measure, '/with/M');
  return Object.fromEntries(
    node.children().map((operand) => {
      if (operand.kind !== 'authored') {
        throw new Error(`Expected an authored operand, got ${operand.kind}`);
      }
      return [operand.body.pointer, testDialect.render(operand).sql];
    }),
  );
}

describe('measureNode', () => {
  it('carries the SQL fields and scalar references as located operands', () => {
    expect({
      counter: operands({
        counter: { value: 'Value', where: "MetricName = 'rx'", temporality: 'delta' },
      }),
      sli: operands({ sli: { good: 'Good', total: 'Total' } }),
    }).toEqual({
      counter: {
        '/with/M/counter/value': 'Value',
        '/with/M/counter/where': "MetricName = 'rx'",
      },
      sli: { '/with/M/sli/good': 'Good', '/with/M/sli/total': 'Total' },
    });
  });

  it('returns the authored measure and refuses to render', () => {
    const measure: ViewMeasure = { rate: { of: 'Bytes' } };
    const node = measureNode(testInterning.cached, measure, '');
    expect({
      node: QueryMeasureNode.is(node),
      definition: ViewMeasureDefinition.is(node.body.measure),
      measure: viewMeasureOf(node) === measure,
    }).toEqual({ node: true, definition: true, measure: true });
    expect(() => testDialect.render(node)).toThrowError(/lowered before it renders/);
  });
});
