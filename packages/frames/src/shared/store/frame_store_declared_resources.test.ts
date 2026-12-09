import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { reachableBindings, relationResources } from '../db/resources/relation_resources.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { secondRunConstructions } from '../testing/second_build_constructions.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import { viewScope } from '../view/model/view_scope.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import type { FrameStore } from './frame_store.ts';

const LOGS: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

/** A frame that imports `logs` from `frame`. */
function importer(frame: string): FrameDefinition {
  return { view: { imports: { [frame]: { tables: ['logs'] } }, tables: {} } };
}

/** A resources file declaring one column on the hosting frame's `logs`. */
function column(key: string, expression: string): ResourcesFileDefinition {
  return { resources: { [key]: { enabled: true, column: { table: 'logs', expression } } } };
}

const FILES = {
  '@frames/views/logs.frame.json': LOGS,
  '@frames/views/logs/acceleration.resources.json': column(
    'pod',
    "ResourceAttributes['k8s.pod.name']",
  ),
  '@frames/services/index.frame.json': importer('views/logs'),
  '@frames/services/acceleration.resources.json': column('version', "LogAttributes['version']"),
  '@frames/services/detail/index.frame.json': importer('services'),
  '@frames/hosts/index.frame.json': importer('views/logs'),
};

/** The refs of the declarations reachable from the `logs` table of `frame`'s parameterized view. */
async function reachableFrom(store: FrameStore, frame: string): Promise<string[]> {
  const route = await store.resolveResourceInvocation(frame);
  return reachableBindings(route.parameterized.relations.get('logs')!.viewRelation).map(
    (binding) => `${binding.ref} -> ${binding.bound}`,
  );
}

describe('FrameStore declared resources', () => {
  it('reaches the bindings of the chain of a table and nothing beside it', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const reached = Object.fromEntries(
      await Promise.all(
        ['views/logs', 'services', 'services/detail', 'hosts'].map(
          async (frame) => [frame, await reachableFrom(store, frame)] as const,
        ),
      ),
    );
    expect(reached).toEqual({
      'views/logs': ['@frames/views/logs/acceleration.resources.json#pod -> views/logs#logs'],
      services: [
        '@frames/services/acceleration.resources.json#version -> services#logs',
        '@frames/views/logs/acceleration.resources.json#pod -> views/logs#logs',
      ],
      'services/detail': [
        '@frames/services/acceleration.resources.json#version -> services#logs',
        '@frames/views/logs/acceleration.resources.json#pod -> views/logs#logs',
      ],
      hosts: ['@frames/views/logs/acceleration.resources.json#pod -> views/logs#logs'],
    });
  });

  it('binds a resource to the relation node the routes of its host pattern read', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const route = await store.getRouteInvocation('views/logs');
    const view = await store.getViewNode('views/logs');
    const relation = route.parameterized.relations.get('logs')!;
    const [resource] = relationResources(relation.viewRelation);
    expect({
      parameterized: view.parameterize(route.parameterized.scope) === route.parameterized,
      sameScopeKey:
        view.parameterize(viewScope(testInterning.cached, route.parameterized.scope)) ===
        route.parameterized,
      bound: resource!.body.table.table === relation.bound(route.values),
    }).toEqual({ parameterized: true, sameScopeKey: true, bound: true });
  });

  it('builds the view of the edited frame and of its importers again and keeps the others', async () => {
    const fixture = await createFrameFixture(FILES);
    const store = fixture.store();
    const before = await store.getViewNode('services/detail');
    expect(await store.getViewNode('services/detail')).toBe(before);

    await fixture.write(
      '@frames/services/acceleration.resources.json',
      column('version', "LogAttributes['release']"),
    );
    const edited = await store.getViewNode('services/detail');
    expect({
      replaced: edited !== before,
      services: edited.closure.get('services') === before.closure.get('services'),
      views: edited.closure.get('views/logs') === before.closure.get('views/logs'),
    }).toEqual({ replaced: true, services: false, views: true });

    await fixture.write(
      '@frames/services/detail/more.resources.json',
      column('host', "ResourceAttributes['host.name']"),
    );
    const created = await store.getViewNode('services/detail');
    expect({
      detail: relationResources(created.relations.get('logs')!).map((binding) => binding.ref),
      services: created.closure.get('services') === edited.closure.get('services'),
    }).toEqual({
      detail: ['@frames/services/detail/more.resources.json#host'],
      services: true,
    });
  });

  it('keeps the view of a file with an unresolved template until the template appears', async () => {
    const path = '@frames/views/logs/acceleration.resources.json';
    const fixture = await createFrameFixture({
      ...FILES,
      [path]: {
        resources: {
          ...column('pod', "ResourceAttributes['k8s.pod.name']").resources,
          host: { enabled: true, use: './shared.templates.json#host' },
        },
      },
    });
    const store = fixture.store();
    const refs = (view: ViewNode) =>
      relationResources(view.relations.get('logs')!).map((binding) => binding.ref);
    const before = await store.getViewNode('views/logs');
    const again = await store.getViewNode('views/logs');
    // The update below disposes the view node, so its resources are read first.
    const beforeRefs = refs(before);

    await fixture.write('@frames/views/logs/shared.templates.json', {
      templates: {
        resources: {
          host: {
            reference: { column: { table: 'logs', expression: "ResourceAttributes['host.name']" } },
          },
        },
      },
    });
    const resolved = await store.getViewNode('views/logs');
    expect({
      before: beforeRefs,
      same: again === before,
      resolved: refs(resolved),
    }).toEqual({
      before: [`${path}#pod`],
      same: true,
      resolved: [`${path}#pod`, `${path}#host`],
    });
  });
});

describe('FrameStore with a hosted resources file that fails to load', () => {
  const BROKEN = '@frames/views/logs/broken.resources.json';
  const TEMPLATES = '@frames/views/logs/shared.templates.json';
  const TEMPLATES_OVERLAY = '@frames/views/logs/shared.templates.overrides.json';
  const WORKFLOWS = '@frames/views/logs/checks.workflows.json';
  const HOST_COLUMN = {
    reference: { column: { table: 'logs', expression: "ResourceAttributes['host.name']" } },
  };

  /**
   * The view of `frame` with the refs of the resources of `logs` in it and
   * what a second read builds, and the host route that the store resolves for
   * {@link WORKFLOWS}.
   */
  async function read(store: FrameStore, frame: string) {
    const view = await store.getViewNode(frame);
    const hostRoute = await store.resolveHostRoute(WORKFLOWS);
    let second = view;
    const constructed = await secondRunConstructions(async (run) => {
      if (run === 1) {
        second = await store.getViewNode(frame);
      }
    });
    return {
      view,
      hostRoute,
      report: {
        refs: reachableBindings(view.relations.get('logs')!).map((binding) => binding.ref),
        sameView: second === view,
        constructed,
      },
    };
  }

  it.each([
    {
      name: 'a file that fails validation',
      broken: { resources: { host: { enabled: true, column: { table: 'logs' } } } },
      overlay: {},
      fixed: { path: BROKEN, value: column('host', "ResourceAttributes['host.name']") },
    },
    {
      name: 'a file whose template file has an overlay that does not parse',
      broken: { resources: { host: { enabled: true, use: './shared.templates.json#host' } } },
      overlay: '{ "templates": ',
      fixed: { path: TEMPLATES_OVERLAY, value: {} },
    },
  ])(
    'keeps the view and the host route of $name until a file it read changes',
    async ({ broken, overlay, fixed }) => {
      const fixture = await createFrameFixture({
        ...FILES,
        [BROKEN]: broken as ResourcesFileDefinition,
        [TEMPLATES]: { templates: { resources: { host: HOST_COLUMN } } },
        [TEMPLATES_OVERLAY]: overlay,
        [WORKFLOWS]: { workflows: {} },
      });
      const store = fixture.store();
      const failing = await read(store, 'views/logs');
      const importer = await read(store, 'services/detail');

      await fixture.write(fixed.path, fixed.value);
      const repaired = await read(store, 'views/logs');
      const importerAfter = await read(store, 'services/detail');

      const kept = { sameView: true, constructed: [] };
      const pod = '@frames/views/logs/acceleration.resources.json#pod';
      const version = '@frames/services/acceleration.resources.json#version';
      expect({
        failing: failing.report,
        importer: importer.report,
        importsFailing: importer.view.closure.get('views/logs') === failing.view,
        sameHostRoute: importer.hostRoute === failing.hostRoute,
        repaired: repaired.report,
        importerAfter: importerAfter.report,
        rebuilt: {
          view: repaired.view !== failing.view,
          hostRoute: repaired.hostRoute !== failing.hostRoute,
          importer: importerAfter.view !== importer.view,
        },
      }).toEqual({
        failing: { refs: [pod], ...kept },
        importer: { refs: [version, pod], ...kept },
        importsFailing: true,
        sameHostRoute: true,
        repaired: { refs: [pod, `${BROKEN}#host`], ...kept },
        importerAfter: { refs: [version, pod, `${BROKEN}#host`], ...kept },
        rebuilt: { view: true, hostRoute: true, importer: true },
      });
    },
  );

  it('keeps the view of a file whose host route fails to resolve until a file of the route changes', async () => {
    const OVERLAY = '@frames/hosts/index.frame.overrides.json';
    const RESOURCES = '@frames/hosts/web/acceleration.resources.json';
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/hosts/web/index.frame.json': importer('views/logs'),
      [RESOURCES]: column('zone', "ResourceAttributes['cloud.zone']"),
      [OVERLAY]: '{ "view": ',
    });
    const store = fixture.store();
    const refs = (view: ViewNode) =>
      relationResources(view.relations.get('logs')!).map((binding) => binding.ref);
    const failing = await store.getViewNode('hosts/web');
    const constructed = await secondRunConstructions(() => store.getViewNode('hosts/web'));
    const again = await store.getViewNode('hosts/web');

    await fixture.write(OVERLAY, {});
    const repaired = await store.getViewNode('hosts/web');
    expect({
      failing: refs(failing),
      same: again === failing,
      constructed,
      repaired: refs(repaired),
    }).toEqual({ failing: [], same: true, constructed: [], repaired: [`${RESOURCES}#zone`] });
  });
});

describe('FrameStore projection items', () => {
  /** The `logs` view defines scalars over a Map, a column, and an environment value. */
  const VIEW: FrameDefinition = {
    view: {
      tables: {
        logs: {
          table: {
            from: 'otel_logs',
            timestamp: 'Timestamp',
            with: {
              ServiceVersion: "ResourceAttributes['service.version']",
              Environment: "ResourceAttributes['deployment.environment']",
              Service: 'ServiceName',
            },
          },
        },
      },
    },
  };

  it('accepts stored columns from the projection table or its imports and physical columns', async () => {
    const fixture = await createFrameFixture({
      '@frames/views/logs.frame.json': VIEW,
      '@frames/views/logs/acceleration.resources.json': {
        resources: {
          version: { enabled: true, column: { table: 'logs', expression: 'ServiceVersion' } },
          by_environment: {
            enabled: true,
            projection: { table: 'logs', order_by: ['Environment', 'Timestamp'] },
          },
        },
      },
      '@frames/services/index.frame.json': importer('views/logs'),
      '@frames/services/acceleration.resources.json': {
        resources: {
          environment: { enabled: true, column: { table: 'logs', expression: 'Environment' } },
          by_version: {
            enabled: true,
            projection: { table: 'logs', order_by: ['ServiceVersion', 'Service', 'Timestamp'] },
          },
        },
      },
    });
    const store = fixture.store({
      resources: {
        deployment: 'noemata',
        dialect: passThroughViewDialect(clickhouseDialect),
        supports: () => ({ ok: true }),
        projectionItem: testProjectionItem(clickhouseDialect),
        columnType: testColumnType,
        columnCodec: testColumnCodec,
        indexType: testIndexType,
      },
    });
    const { diagnostics } = await store.validateAll();
    // The `services` column for `Environment` is bound to an importer of the base view.
    expect(serializeDiagnosticsById(diagnostics.errors)).toEqual({
      '@frames/views/logs/acceleration.resources.json': [
        '/resources/by_environment/projection/order_by/0 Resource "by_environment": no enabled column resource stores `Environment` on view table views/logs#logs or a table it imports or derives from. Declare a column resource with "expression": "Environment" bound to one of those tables.',
      ],
    });
  });

  it('passes the column declarations of the chain to the support check of a projection', async () => {
    const fixture = await createFrameFixture({
      '@frames/views/logs.frame.json': VIEW,
      '@frames/views/logs/acceleration.resources.json': {
        resources: {
          version: { enabled: true, column: { table: 'logs', expression: 'ServiceVersion' } },
          release: { enabled: false, column: { table: 'logs', expression: 'Environment' } },
        },
      },
      '@frames/services/index.frame.json': importer('views/logs'),
      '@frames/services/acceleration.resources.json': {
        resources: {
          by_version: {
            enabled: true,
            projection: { table: 'logs', order_by: ['ServiceVersion', 'Timestamp'] },
          },
        },
      },
    });
    const seen: Record<string, string[]> = {};
    const store = fixture.store({
      resources: {
        deployment: 'noemata',
        dialect: passThroughViewDialect(clickhouseDialect),
        supports: (declaration, context) => {
          if ('projection' in declaration.resource) {
            seen[declaration.name] = [...context.declarations.keys()].sort();
          }
          return { ok: true };
        },
        projectionItem: testProjectionItem(clickhouseDialect),
        columnType: testColumnType,
        columnCodec: testColumnCodec,
        indexType: testIndexType,
      },
    });
    const { diagnostics } = await store.validateAll();
    expect({ errors: serializeDiagnosticsById(diagnostics.errors), seen }).toEqual({
      errors: {},
      seen: {
        '@frames/services/acceleration.resources.json#by_version': [
          '@frames/services/acceleration.resources.json#by_version',
          '@frames/views/logs/acceleration.resources.json#version',
        ],
      },
    });
  });
});
