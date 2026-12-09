import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ComposedEmitValue } from '@noemata/frames-schema/effects/composed_emit.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { DescendantFrameRoute } from '../../store/route_trie.ts';
import { identifyingValue } from '../records/identity_values.ts';
import {
  observedFrameAttributes,
  parseObservedRoute,
  resolveObservedRoute,
} from './observed_route.ts';

const view: { routes: readonly DescendantFrameRoute[] } = {
  routes: [
    { id: '@otel/hosts/{HostName}', params: ['HostName'] },
    { id: '@otel/services/{ServiceName}', params: ['ServiceName'] },
    {
      id: '@otel/services/{ServiceName}/operations/{Operation}',
      params: ['ServiceName', 'Operation'],
    },
  ],
};

describe('resolveObservedRoute', () => {
  test('parses the authored route pattern', () => {
    expect(resolveObservedRoute({ observed_route: '@otel/k8s/{Ns}/pods/{Pod}' }, view)).toEqual({
      routeId: '@otel/k8s/{Ns}/pods/{Pod}',
      segments: [
        { literal: '@otel' },
        { literal: 'k8s' },
        { column: 'Ns' },
        { literal: 'pods' },
        { column: 'Pod' },
      ],
    });
    expect(() => parseObservedRoute('')).toThrow(DetectionConfigError);
  });

  test('infers the unique matching descendant route from group columns', () => {
    expect(resolveObservedRoute({ group_by: 'ServiceName' }, view)?.routeId).toBe(
      '@otel/services/{ServiceName}',
    );
    expect(resolveObservedRoute({ group_by: ['Operation', 'ServiceName'] }, view)?.routeId).toBe(
      '@otel/services/{ServiceName}/operations/{Operation}',
    );
    expect(resolveObservedRoute({ group_by: 'Region' }, view)).toBeNull();
    expect(resolveObservedRoute({}, view)).toBeNull();
    expect(resolveObservedRoute({ group_by: 'ServiceName' }, null)).toBeNull();
  });

  test('returns no route when multiple descendants match', () => {
    const ambiguous: { routes: readonly DescendantFrameRoute[] } = {
      routes: [
        { id: '@otel/services/{ServiceName}', params: ['ServiceName'] },
        { id: '@otel/callers/{ServiceName}', params: ['ServiceName'] },
      ],
    };
    expect(resolveObservedRoute({ group_by: 'ServiceName' }, ambiguous)).toBeNull();
  });

  test('selects a matching parent route over its tied subpages', () => {
    const subpages: { routes: readonly DescendantFrameRoute[] } = {
      routes: [
        { id: '@claude_code/mcp/servers/{McpServerName}', params: ['McpServerName'] },
        { id: '@claude_code/mcp/servers/{McpServerName}/tools', params: ['McpServerName'] },
        { id: '@claude_code/sessions/{SessionId}', params: ['SessionId'] },
        { id: '@claude_code/users/{UserEmail}/usage', params: ['UserEmail'] },
        { id: '@claude_code/users/{UserEmail}/work', params: ['UserEmail'] },
      ],
    };
    const observed = (group_by: string[]) =>
      resolveObservedRoute({ group_by }, subpages)?.routeId ?? null;
    expect({
      server: observed(['McpServerName']),
      server_and_session: observed(['McpServerName', 'SessionId']),
      user_subpages: observed(['UserEmail']),
    }).toEqual({
      server: '@claude_code/mcp/servers/{McpServerName}',
      server_and_session: null,
      user_subpages: null,
    });
  });
});

describe('observedFrameAttributes', () => {
  test('builds the route pattern and a row-based frame ID', () => {
    const observed = parseObservedRoute('@otel/services/{ServiceName}');
    const { 'noemata.frame_id': frameId, ...attributes } = observedFrameAttributes(
      testInterning.cached,
      observed,
      ['ServiceName', 'value'],
    );
    expect({ frameId: expressionSQL(frameId), attributes }).toEqual({
      frameId: testDialect.render(
        q.uncached.call('concat', [
          q.uncached.string('@otel'),
          q.uncached.string('/'),
          q.uncached.string('services'),
          q.uncached.string('/'),
          q.uncached.encodeRouteSegment(
            identifyingValue(testInterning.cached, q.uncached.ident('ServiceName')),
          ),
        ]),
      ).sql,
      attributes: { 'noemata.route': { literal: '@otel/services/{ServiceName}' } },
    });
  });

  test('returns no attributes without a route and rejects missing output columns', () => {
    expect(observedFrameAttributes(testInterning.cached, null, ['value'])).toEqual({});
    expect(() =>
      observedFrameAttributes(
        testInterning.cached,
        parseObservedRoute('@otel/services/{ServiceName}'),
        ['value'],
      ),
    ).toThrow('names columns the evaluation does not output: ServiceName');
  });
});

/** The rendered SQL of an expression attribute value. */
function expressionSQL(value: ComposedEmitValue | undefined): string {
  if (typeof value !== 'object' || value === null || !('expression' in value)) {
    throw new TypeError('expected an expression value');
  }
  return testDialect.render(value.expression).sql;
}
