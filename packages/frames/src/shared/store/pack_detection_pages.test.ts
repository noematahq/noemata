import { expect, it } from 'vitest';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { authoredExpression } from '../testing/predicate_text.ts';
import type { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';

/**
 * Returns the string value of a literal, or the bound value of a WITH scalar
 * identifier: a scalar's expression, or the value the route binds to a
 * placeholder scalar.
 */
function stringValue(node: QueryNode, route: ViewInvocationNode): string {
  if (node.kind === 'literal' && 'string' in node.body) {
    return node.body.string.value;
  }
  if (node.kind === 'identifier' && typeof node.body === 'string') {
    const binding = route.parameterized.bindings.get(node.body);
    if (binding !== undefined && 'placeholder' in binding) {
      return route.parameters[node.body]!;
    }
    if (
      binding !== undefined &&
      'scalar' in binding &&
      typeof binding.scalar.expression !== 'string'
    ) {
      return stringValue(binding.scalar.expression, route);
    }
  }
  throw new Error(`Unexpected frames element ${JSON.stringify(node)}`);
}

/** Returns the frame IDs that `table` passes in its `frames` parameter. */
function boundFrames(route: ViewInvocationNode, table: string): string[] {
  const scalar = route.parameterized.relations.get(table)?.scalars.get('frames');
  if (scalar === undefined || !('expression' in scalar)) {
    throw new Error(`${table} has no frames expression`);
  }
  const expression = authoredExpression(scalar.expression);
  if (
    typeof expression === 'string' ||
    !(expression.kind === 'macro') ||
    !('list' in expression.body)
  ) {
    throw new Error(`${table} frames is not an array`);
  }
  return expression.body.list.elements.map((element) => stringValue(element, route));
}

it('binds the frames each pack detections page reads', async () => {
  const store = (await createFrameFixture(packFiles())).store();
  const routes = [
    '+/detections',
    '@opentelemetry/+/detections',
    '@clickhouse/+/detections',
    '@noemata/+/detections',
  ];

  const bound = await Promise.all(
    routes.map(async (id) => {
      const { invocation } = await store.resolveRouteView({ frame: { id, query: {} } });
      return [
        id,
        {
          detections: boundFrames(invocation, 'detections'),
          workflow_readings: boundFrames(invocation, 'workflow_readings'),
        },
      ] as const;
    }),
  );

  expect(Object.fromEntries(bound)).toEqual({
    '+/detections': { detections: [''], workflow_readings: [''] },
    '@opentelemetry/+/detections': {
      detections: ['@opentelemetry'],
      workflow_readings: ['@opentelemetry'],
    },
    '@clickhouse/+/detections': {
      detections: ['@clickhouse', '@opentelemetry/services/clickhouse'],
      workflow_readings: ['@clickhouse', '@opentelemetry/services/clickhouse'],
    },
    '@noemata/+/detections': { detections: ['@noemata'], workflow_readings: ['@noemata'] },
  });
});
