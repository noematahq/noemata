import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { testWorkflowView } from '../testing/workflow_view.ts';
import { type ViewScope, type ViewInvocationValues, viewScope } from '../view/model/view_scope.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { ViewNode } from '../view/model/view_node.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { hostViewHash, workflowViewHash } from './workflow_view_hash.ts';

const SCOPE = viewScope(testInterning.cached, {
  params: { service: { column: 'service' } },
  bindings: [],
  where: [],
});

const VALUES: ViewInvocationValues = {
  params: { service: 'api' },
  frameId: 'services',
  hostFrameId: 'services',
};

const SERVICES: FrameDefinition = {
  view: {
    tables: {
      traces: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            status: { value: { expression: 'StatusCode', title: 'Status' } },
          },
        },
      },
    },
  },
};

const COMMON: FrameDefinition = {
  view: {
    tables: { errors: { table: { from: 'otel_traces', where: "StatusCode = 'Error'" } } },
  },
};

/** Builds a `services` view snapshot from frame definitions keyed by workspace path. */
async function snapshot(
  files: Readonly<Record<string, FrameDefinition>>,
): Promise<ViewInstanceNode> {
  const view = await testWorkflowView('services', files);
  return new ViewInstanceNode(
    new ViewInvocationNode(view.view.parameterize(SCOPE), VALUES),
    view.route,
    TEST_NODE_HOST,
  );
}

/** `base` with its parameterized view under `scope` and the route's `values`. */
function rescoped(
  base: ViewInstanceNode,
  scope: ViewScope,
  values: ViewInvocationValues,
): ViewInstanceNode {
  return new ViewInstanceNode(
    new ViewInvocationNode(base.view.parameterize(scope), values),
    base.route,
    TEST_NODE_HOST,
  );
}

/** The view hash that the store computes for the host route of `instance`. */
function hashOf(instance: ViewInstanceNode): string {
  return hostViewHash(instance.invocation, instance.route!.fileFrame.frameDocumentId);
}

const SERVICES_PATH = '@frames/services.frame.json';
const COMMON_PATH = '@frames/common.frame.json';
const services = await snapshot({ [SERVICES_PATH]: SERVICES });

test('preserves the hash used by continuations and record IDs', () => {
  expect(hashOf(services)).toMatchInlineSnapshot(
    `"faf88079e6ef687b59f428f9e6e8ef9d262e15a3bbd58e6200f2044f6d58a070"`,
  );
});

test('reads the hash that the host route records, and no hash without a host route', () => {
  expect({
    hosted: workflowViewHash(services) === services.route!.viewHash,
    unhosted: workflowViewHash({ route: null }),
  }).toEqual({ hosted: true, unhosted: null });
});

test('ignores settings, schema paths, and display titles', async () => {
  const edited = await snapshot({
    [SERVICES_PATH]: {
      ...SERVICES,
      settings: { default_timerange: { from: '-12h' } },
      $schema: './new-schema.json',
      view: {
        tables: {
          traces: {
            table: {
              from: 'otel_traces',
              timestamp: 'Timestamp',
              with: {
                status: { value: { expression: 'StatusCode', title: 'Response status' } },
              },
            },
          },
        },
      },
    },
  });
  const settings = new ViewInstanceNode(
    services.invocation,
    {
      ...services.route!,
      settings: { default_timerange: { from: '-12h' } },
    },
    TEST_NODE_HOST,
  );
  expect(hashOf(edited)).toBe(hashOf(services));
  expect(hashOf(settings)).toBe(hashOf(services));
});

test('includes view expressions and route scope in the hash', async () => {
  const source = await snapshot({
    [SERVICES_PATH]: {
      ...SERVICES,
      view: {
        tables: {
          traces: {
            table: {
              from: 'otel_traces',
              timestamp: 'Timestamp',
              where: "service != 'internal'",
              with: { status: { value: { expression: 'StatusCode', title: 'Status' } } },
            },
          },
        },
      },
    },
  });
  const params = rescoped(services, SCOPE, { ...VALUES, params: { service: 'worker' } });
  const scoped = rescoped(
    services,
    viewScope(testInterning.cached, {
      ...SCOPE,
      where: [q.cached.syntax.expression("region = 'eu'")],
    }),
    VALUES,
  );
  const bound = rescoped(
    services,
    viewScope(testInterning.cached, { ...SCOPE, bindings: ['frame'] }),
    {
      ...VALUES,
      params: { ...VALUES.params, frame: 'services/api' },
    },
  );
  expect(hashOf(source)).not.toBe(hashOf(services));
  expect(hashOf(params)).not.toBe(hashOf(services));
  expect(hashOf(scoped)).not.toBe(hashOf(services));
  expect(hashOf(bound)).not.toBe(hashOf(services));
});

test('transitive source semantics participate independently of document order', async () => {
  const importing: FrameDefinition = {
    ...SERVICES,
    view: { ...SERVICES.view, imports: { common: { tables: ['errors'] } } },
  };
  const imported = await snapshot({ [SERVICES_PATH]: importing, [COMMON_PATH]: COMMON });
  const reordered = await snapshot({ [COMMON_PATH]: COMMON, [SERVICES_PATH]: importing });
  const edited = await snapshot({
    [SERVICES_PATH]: importing,
    [COMMON_PATH]: {
      view: { tables: { errors: { table: { from: 'otel_traces', where: "service = 'worker'" } } } },
    },
  });
  expect(hashOf(reordered)).toBe(hashOf(imported));
  expect(hashOf(edited)).not.toBe(hashOf(imported));
});

test('preserves the hash of documents with a scope and imports', async () => {
  const scoped = await snapshot({
    [SERVICES_PATH]: {
      ...SERVICES,
      scope: { where: "ServiceName != ''" },
      view: { ...SERVICES.view, imports: { common: { tables: ['errors'] } } },
    },
    [COMMON_PATH]: COMMON,
  });
  expect(hashOf(scoped)).toMatchInlineSnapshot(
    `"064bcd165ec1f7800e52b7ad7a37c40565c43b3927d2c80a212c0a3b1036a4e5"`,
  );
});

test('includes the enabled inline views of each frame in the hash', () => {
  const withViews = (from: string): ViewInstanceNode =>
    new ViewInstanceNode(
      new ViewInvocationNode(
        new ViewNode(
          services.view.document,
          services.view.dialect,
          services.view.settings,
          [],
          { ...services.view.body, inlineViews: new Map([['otel_traces', { from }]]) },
          TEST_NODE_HOST,
        ).parameterize(SCOPE),
        VALUES,
      ),
      services.route,
      TEST_NODE_HOST,
    );
  expect(hashOf(withViews('numbers(2)'))).not.toBe(hashOf(services));
  expect(hashOf(withViews('numbers(3)'))).not.toBe(hashOf(withViews('numbers(2)')));
});
