import { describe, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';

import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { predicateText } from '../../testing/predicate_text.ts';
import { FrameViews } from '../../testing/frame_views.ts';

import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import {
  scalarNodeOf,
  parameterizedViewOf,
  type ScalarFixture,
} from '../../testing/view_fixtures.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';

import { ViewInvocationNode } from './view_invocation_node.ts';
import { UNSCOPED, viewScope } from './view_scope.ts';
import type { ViewNode } from './view_node.ts';
import type { ParameterizedViewRelationNode } from './parameterized_view_node.ts';

function baseView(): Promise<ViewNode> {
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          spans: { table: { from: 'spans', timestamp: 'Timestamp', where: "Kind = 'server'" } },
          catalog: { table: { from: 'catalog', disable_auto_scope: true } },
        },
      },
    },
    { path: '@frames/base.frame.json' },
  );
  return new FrameViews(async (name) => {
    throw new Error(`unexpected frame lookup: ${name}`);
  }, TEST_VIEW_DIALECT).view(document);
}

/** The values of the route `hosts/node-1`. */
const NODE = {
  params: { HostName: 'node-1' },
  frameId: 'hosts/node-1',
  hostFrameId: 'hosts/node-1',
};

/** The `_host_frame_id` scalar of a bound relation. */
function hostFrame(table: ParameterizedViewRelationNode): QueryExpressionNode {
  const scalar = table.scalars.get('_host_frame_id');
  if (scalar === undefined || 'measure' in scalar || typeof scalar.expression === 'string') {
    throw new Error('expected a node scalar');
  }
  return scalar.expression;
}

const hostScope = viewScope(testInterning.cached, {
  params: { HostName: { column: 'host_name' } },
  bindings: [],
  where: [q.cached.syntax.expression('has(mapValues(ResourceAttributes), {HostName:String})')],
});

describe('ViewNode.parameterize', () => {
  it('declares the host frame id and adds no filter for an unscoped view', async () => {
    const parameterized = (await baseView()).parameterize(UNSCOPED);
    expect({
      bindings: Object.fromEntries(parameterized.bindings),
      route: [...parameterized.relations.values()].map((table) => table.route),
    }).toEqual({
      bindings: { _host_frame_id: { placeholder: { title: 'Host frame', type: 'string' } } },
      route: [[], []],
    });
  });

  it('binds the values of a route as parameters, with the host frame id', async () => {
    const route = new ViewInvocationNode(
      (await baseView()).parameterize(
        viewScope(testInterning.cached, {
          params: { ServiceName: { column: 'ServiceName' } },
          bindings: ['frame'],
          where: [],
        }),
      ),
      {
        params: { ServiceName: 'checkout', frame: 'services/checkout' },
        frameId: 'services/checkout',
        hostFrameId: 'services/checkout',
      },
    );
    expect({
      bindings: [...route.parameterized.bindings.keys()],
      parameters: route.parameters,
    }).toEqual({
      bindings: ['_host_frame_id'],
      parameters: {
        ServiceName: 'checkout',
        frame: 'services/checkout',
        _host_frame_id: 'services/checkout',
      },
    });
  });

  it('gives each parameterized relation the route predicates unless the table opted out', async () => {
    const view = await baseView();
    const parameterized = view.parameterize(hostScope);
    const spans = parameterized.relations.get('spans')!;
    const catalog = parameterized.relations.get('catalog')!;
    const bound = spans.bound(NODE);
    expect({
      spansTable: spans.viewRelation === view.relations.get('spans'),
      spansRoute: spans.route.map(predicateText),
      spansWhere: predicateText(spans.where!),
      spansScoped: predicateText(spans.scopedWhere!),
      catalogRoute: catalog.route,
      catalogScoped: catalog.scopedWhere,
      boundWhere: predicateText(bound.where!),
      boundRoute: bound.route,
      boundHost: predicateText(hostFrame(bound)),
      catalogBound: catalog.bound(NODE).where,
    }).toEqual({
      spansTable: true,
      spansRoute: [
        'host_name = {HostName:String}',
        'has(mapValues(ResourceAttributes), {HostName:String})',
      ],
      spansWhere: "Kind = 'server'",
      spansScoped:
        "Kind = 'server' AND host_name = {HostName:String} AND has(mapValues(ResourceAttributes), {HostName:String})",
      catalogRoute: [],
      catalogScoped: undefined,
      boundWhere:
        "Kind = 'server' AND host_name = 'node-1' AND has(mapValues(ResourceAttributes), 'node-1')",
      boundRoute: [],
      boundHost: "'hosts/node-1'",
      catalogBound: undefined,
    });
  });

  it('returns one bound relation per host frame id and param values', async () => {
    const spans = (await baseView()).parameterize(hostScope).relations.get('spans')!;
    const other = { ...NODE, params: { HostName: 'node-2' } };
    expect({
      sameValues: spans.bound(NODE) === spans.bound({ ...NODE, params: { ...NODE.params } }),
      otherFrame: spans.bound(NODE) === spans.bound({ ...NODE, frameId: 'hosts/node-1/+/x' }),
      otherParams: spans.bound(NODE) === spans.bound(other),
      otherHost: spans.bound(NODE) === spans.bound({ ...NODE, hostFrameId: 'hosts' }),
    }).toEqual({ sameValues: true, otherFrame: true, otherParams: false, otherHost: false });
  });

  it('shares one parameterized view between the routes of a pattern', async () => {
    const view = await baseView();
    const parameterized = view.parameterize(hostScope);
    const first = new ViewInvocationNode(parameterized, {
      params: { HostName: 'node-1' },
      frameId: 'hosts/node-1',
      hostFrameId: 'hosts/node-1',
    });
    const second = new ViewInvocationNode(parameterized, {
      params: { HostName: 'node-2' },
      frameId: 'hosts/node-2',
      hostFrameId: 'hosts/node-2',
    });
    expect({
      view: first.parameterized === second.parameterized,
      spans:
        first.parameterized.relations.get('spans') === second.parameterized.relations.get('spans'),
      predicates: first.parameterized.scope.predicates === second.parameterized.scope.predicates,
      parameters: [first.parameters.HostName, second.parameters.HostName],
    }).toEqual({ view: true, spans: true, predicates: true, parameters: ['node-1', 'node-2'] });
  });

  it('keeps one unscoped route per view', async () => {
    const view = await baseView();
    expect({
      same: view.unscopedInvocation() === view.unscopedInvocation(),
      tables:
        view.unscopedInvocation().parameterized.relations.get('spans')!.viewRelation ===
        view.relations.get('spans'),
    }).toEqual({ same: true, tables: true });
  });
});

describe('ParameterizedViewNode.declaredScalar', () => {
  it('returns the scalar of the last table that declares the name and reads only that table', () => {
    const first = scalarNodeOf({ expression: 'Duration', title: 'First duration' });
    const last = scalarNodeOf({ expression: 'Duration', title: 'Last duration' });
    const other = scalarNodeOf({ expression: 'ServiceName', title: 'Service' });
    const view = parameterizedViewOf({
      spans: {
        table: 'spans',
        scalars: new Map<string, ScalarFixture>([
          ['Duration', first],
          ['ServiceName', other],
        ]),
      },
      logs: { table: 'logs', scalars: new Map<string, ScalarFixture>([['Duration', last]]) },
    });
    // The first read builds the index of declaring tables, which reads no scalar by name.
    expect(view.declaredScalar('Missing')).toBeUndefined();
    const reads = [...view.relations.values()].map(({ scalars }) => vi.spyOn(scalars, 'get'));

    expect({
      ServiceName: view.declaredScalar('ServiceName') === other,
      Duration: view.declaredScalar('Duration') === last,
      Missing: view.declaredScalar('Missing'),
    }).toEqual({ ServiceName: true, Duration: true, Missing: undefined });
    expect(reads.map((get) => get.mock.calls.map(([name]) => name))).toEqual([
      ['ServiceName'],
      ['Duration'],
    ]);
  });
});
