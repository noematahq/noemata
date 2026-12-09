import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_SETTINGS_PATH } from '@noemata/cwd/deployment/settings';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { workflowViewHash } from '../workflows/workflow_view_hash.ts';
import { hostViewInstance } from '../testing/workflow_instance.ts';

/** Flushes enough macrotasks for the store to process a file change. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const CLUSTER = "clusterAllReplicas(_cluster_name, merge('system', '^query_log(_[0-9]+)?$'))";

/** The `system` frame: one table over the `query_log` name, a derivation, and a physical table. */
const SYSTEM: FrameDefinition = {
  view: {
    tables: {
      queries: { table: { from: 'query_log', timestamp: 'event_time' } },
      selects: { table: { from: 'queries', where: "query_kind = 'Select'" } },
      parts: { table: { from: 'system.parts' } },
      ids: { table: { from: { query: { from: 'query_log', select: ['query_id'] } } } },
    },
  },
};

/** The `merge` inline view, enabled, and the `all_query_log` variant, disabled. */
function logs(enabled: { merge: boolean; all: boolean }): ResourcesFileDefinition {
  return {
    resources: {
      query_log: { enabled: enabled.merge, inline_view: { query: { from: CLUSTER } } },
      query_log_all: {
        enabled: enabled.all,
        inline_view: {
          name: 'query_log',
          query: { from: 'clusterAllReplicas(_cluster_name, system.all_query_log)' },
        },
      },
    },
  };
}

const LOGS = '@frames/system/logs.resources.json';
const WORKFLOWS = '@frames/system/checks.workflows.json';

async function fixtureWith(enabled: { merge: boolean; all: boolean }) {
  return createFrameFixture({
    '@frames/system/index.frame.json': SYSTEM,
    [LOGS]: logs(enabled),
    [WORKFLOWS]: { workflows: {} } satisfies WorkflowsFileDefinition,
    '@frames/other/index.frame.json': {
      view: { tables: { query_log: { table: {} } } },
    } satisfies FrameDefinition,
  });
}

describe('inline views', () => {
  it('reads the enabled inline view where a table names it, and nowhere else', async () => {
    const store = (await fixtureWith({ merge: true, all: false })).store({});
    const [system, other] = await Promise.all([
      store.getViewNode('system'),
      store.getViewNode('other'),
    ]);
    const table = (frame: typeof system, name: string) => {
      const viewRelation = frame.relations.get(name)!;
      return { table: viewRelation.table, relation: viewRelation.relation };
    };
    expect({
      queries: table(system, 'queries'),
      selects: table(system, 'selects'),
      parts: table(system, 'parts'),
      ids: table(system, 'ids'),
      other: table(other, 'query_log'),
    }).toEqual({
      queries: { table: 'queries', relation: { query: { from: CLUSTER } } },
      selects: { table: 'queries', relation: { query: { from: CLUSTER } } },
      parts: { table: 'system.parts', relation: undefined },
      // The root of a query level reads the inline view as a nested level.
      ids: {
        table: 'ids',
        relation: { query: { from: { query: { from: CLUSTER } }, select: ['query_id'] } },
      },
      // An inline view is read only by the tables of the frame hosting its file.
      other: { table: 'query_log', relation: undefined },
    });
  });

  it('reads the other variant once the file enables it instead', async () => {
    const fixture = await fixtureWith({ merge: true, all: false });
    const store = fixture.store({});
    await store.getViewNode('system');
    await fixture.write(LOGS, logs({ merge: false, all: true }));
    await flush();
    const system = await store.getViewNode('system');
    expect(system.relations.get('queries')!.relation).toEqual({
      query: { from: 'clusterAllReplicas(_cluster_name, system.all_query_log)' },
    });
  });

  it('reads an inline view from a resources file added after the frame compiled', async () => {
    const fixture = await fixtureWith({ merge: true, all: false });
    await fixture.remove(LOGS);
    const store = fixture.store({});
    expect((await store.getViewNode('system')).relations.get('queries')!.relation).toBe(undefined);
    await fixture.write(LOGS, logs({ merge: true, all: false }));
    await flush();
    expect((await store.getViewNode('system')).relations.get('queries')!.relation).toEqual({
      query: { from: CLUSTER },
    });
  });

  it('changes the route revision and the workflow view when an inline view changes', async () => {
    const fixture = await fixtureWith({ merge: true, all: false });
    const store = fixture.store({});
    await store.resolveView('system');
    const revision = store.getRouteRevision('system');
    const before = await hostViewInstance(store, WORKFLOWS);
    await fixture.write(LOGS, logs({ merge: false, all: true }));
    await flush();
    const after = await hostViewInstance(store, WORKFLOWS);
    expect({
      revision: store.getRouteRevision('system') > revision,
      invocation: after!.invocation.parameterized === before!.invocation.parameterized,
      hash: workflowViewHash(after) === workflowViewHash(before),
    }).toEqual({ revision: true, invocation: false, hash: false });
  });

  it('builds the view again and changes the route revision when a resources edit keeps the inline views', async () => {
    const fixture = await fixtureWith({ merge: true, all: false });
    const store = fixture.store({});
    await store.resolveView('system');
    const revision = store.getRouteRevision('system');
    const [viewNode, before] = await Promise.all([
      store.getViewNode('system'),
      hostViewInstance(store, WORKFLOWS),
    ]);
    // The disabled variant's query is not one of the enabled inline views.
    const edited: ResourcesFileDefinition = {
      resources: {
        ...logs({ merge: true, all: false }).resources,
        query_log_all: {
          enabled: false,
          inline_view: { name: 'query_log', query: { from: 'system.all_query_log' } },
        },
      },
    };
    await fixture.write(LOGS, edited);
    await flush();
    const [resolvedAgain, after] = await Promise.all([
      store.getViewNode('system'),
      hostViewInstance(store, WORKFLOWS),
    ]);
    expect({
      viewNode: resolvedAgain === viewNode,
      inlineViews: [...resolvedAgain.inlineViews.keys()],
      revision: store.getRouteRevision('system') > revision,
      invocation: after!.invocation.parameterized === before!.invocation.parameterized,
    }).toEqual({
      viewNode: false,
      inlineViews: [...viewNode.inlineViews.keys()],
      revision: true,
      invocation: false,
    });
  });

  it('changes the route revision when an edit fixes a duplicate inline view', async () => {
    const fixture = await fixtureWith({ merge: true, all: true });
    const store = fixture.store({});
    await expect(store.resolveView('system')).rejects.toThrow('Inline view "query_log"');
    const revision = store.getRouteRevision('system');
    await fixture.write(LOGS, logs({ merge: true, all: false }));
    await flush();
    expect(store.getRouteRevision('system')).toBeGreaterThan(revision);
    await expect(store.resolveView('system')).resolves.toMatchObject({
      page: { route: { frameId: 'system' } },
    });
  });

  it('changes the route revision when an edit fixes a duplicate inline view in an imported frame', async () => {
    const fixture = await createFrameFixture({
      '@frames/source/index.frame.json': SYSTEM,
      '@frames/source/logs.resources.json': logs({ merge: true, all: false }),
      '@frames/app/index.frame.json': {
        view: { imports: { source: { tables: ['queries'] } }, tables: {} },
      } satisfies FrameDefinition,
    });
    const store = fixture.store({});
    await store.resolveView('app');
    await fixture.write('@frames/source/logs.resources.json', logs({ merge: true, all: true }));
    await flush();
    await expect(store.resolveView('app')).rejects.toThrow('Inline view "query_log"');
    const broken = store.getRouteRevision('app');
    await fixture.write('@frames/source/logs.resources.json', logs({ merge: true, all: false }));
    await flush();
    expect(store.getRouteRevision('app')).toBeGreaterThan(broken);
    await expect(store.resolveView('app')).resolves.toMatchObject({
      page: { route: { frameId: 'app' } },
    });
  });

  it('changes the route revision when a read succeeds again after a failed read', async () => {
    // Each edit changes only the disabled variant, so the enabled inline views stay the same.
    const withDisabled = (from: string): ResourcesFileDefinition => ({
      resources: {
        ...logs({ merge: true, all: false }).resources,
        query_log_all: { enabled: false, inline_view: { name: 'query_log', query: { from } } },
      },
    });
    const fixture = await fixtureWith({ merge: true, all: false });
    const store = fixture.store({});
    await store.resolveView('system');
    fixture.failingReads.add(LOGS);
    await fixture.write(LOGS, withDisabled('system.all_query_log'));
    await flush();
    await expect(store.resolveView('system')).rejects.toThrow();
    const failed = store.getRouteRevision('system');
    fixture.failingReads.delete(LOGS);
    await fixture.write(
      LOGS,
      withDisabled('clusterAllReplicas(_cluster_name, system.all_query_log)'),
    );
    await flush();
    expect(store.getRouteRevision('system')).toBeGreaterThan(failed);
    await expect(store.resolveView('system')).resolves.toMatchObject({
      page: { route: { frameId: 'system' } },
    });
  });

  it('compiles the edited inline view after an edit during the first read', async () => {
    const numbers = (from: string): ResourcesFileDefinition => ({
      resources: { query_log: { enabled: true, inline_view: { query: { from } } } },
    });
    const fixture = await fixtureWith({ merge: true, all: false });
    await fixture.write(LOGS, numbers('numbers(2)'));
    const store = fixture.store({});
    const relation = async () =>
      (await store.getViewNode('system')).relations.get('queries')!.relation;
    const first = relation();
    await fixture.write(LOGS, numbers('numbers(3)'));
    await first;
    await flush();
    expect(await relation()).toEqual({ query: { from: 'numbers(3)' } });
  });

  it('does not keep a view node whose resources file failed to read', async () => {
    const fixture = await fixtureWith({ merge: true, all: false });
    fixture.failingReads.add(LOGS);
    const store = fixture.store({});
    await expect(store.getViewNode('system')).rejects.toThrow();
    fixture.failingReads.delete(LOGS);
    expect((await store.getViewNode('system')).relations.get('queries')!.relation).toEqual({
      query: { from: CLUSTER },
    });
  });

  it('refuses two enabled inline views of one name', async () => {
    const store = (await fixtureWith({ merge: true, all: true })).store({});
    await expect(store.getViewNode('system')).rejects.toThrow(
      'Inline view "query_log" is enabled in both @frames/system/logs.resources.json#query_log and @frames/system/logs.resources.json#query_log_all.',
    );
  });

  it('validates a workspace whose resources files declare inline views', async () => {
    const store = (await fixtureWith({ merge: true, all: false })).store({});
    const { diagnostics } = await store.validateAll();
    expect(diagnostics.errors).toEqual([]);
  });

  it('lists inline views as resource entries', async () => {
    const store = (await fixtureWith({ merge: true, all: false })).store({});
    const { entries } = await store.listResources();
    expect(
      entries.map(({ name, kind, table, enabled }) => ({ name, kind, table, enabled })),
    ).toEqual([
      { name: 'query_log', kind: 'inline_view', table: 'query_log', enabled: true },
      { name: 'query_log_all', kind: 'inline_view', table: 'query_log', enabled: false },
    ]);
  });

  it('evaluates a query that reads the settings, and reads it again when the settings change', async () => {
    const local = "merge('system', '^query_log(_[0-9]+)?$')";
    const files = await createFrameFixture({
      '@frames/system/index.frame.json': SYSTEM,
      [LOGS]: {
        resources: {
          query_log: {
            enabled: true,
            inline_view: {
              query: {
                '@expr/case': {
                  lookup: {
                    from: {
                      '@expr/get': {
                        from: {
                          '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } },
                        },
                        path: 'value',
                      },
                    },
                    null: { from: local },
                    default: { from: CLUSTER },
                  },
                },
              },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = files.store({});
    const relation = async () =>
      (await store.getViewNode('system')).relations.get('queries')!.relation;
    const clustered = await relation();
    await files.write(
      DEPLOYMENT_SETTINGS_PATH,
      JSON.stringify({ db: { clickhouse: { cluster: null } } }),
    );
    await flush();
    expect({ clustered, local: await relation() }).toEqual({
      clustered: { query: { from: CLUSTER } },
      local: { query: { from: local } },
    });
  });

  it('evaluates resource expressions in the from slot and clauses of a structured query', async () => {
    const local = "merge('system', '^query_log(_[0-9]+)?$')";
    const files = await createFrameFixture({
      '@frames/system/index.frame.json': SYSTEM,
      [LOGS]: {
        resources: {
          query_log: {
            enabled: true,
            inline_view: {
              query: {
                from: {
                  '@expr/case': {
                    lookup: {
                      from: {
                        '@expr/get': {
                          from: {
                            '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } },
                          },
                          path: 'value',
                        },
                      },
                      null: local,
                      default: {
                        '@expr/struct/query': {
                          table_function: {
                            name: 'clusterAllReplicas',
                            arguments: ['_cluster_name', local],
                          },
                        },
                      },
                    },
                  },
                },
                select: { '@expr/literal': ['*', { as: { host: 'FQDN()' } }] },
              },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = files.store({});
    const relation = (await store.getViewNode('system')).relations.get('queries')!.relation;
    const { diagnostics } = await store.validateAll();
    expect({ relation, errors: diagnostics.errors }).toEqual({
      relation: {
        query: {
          from: {
            table_function: { name: 'clusterAllReplicas', arguments: ['_cluster_name', local] },
          },
          select: ['*', { as: { host: 'FQDN()' } }],
        },
      },
      errors: [],
    });
  });

  it('reports an inline view whose evaluated query is not a view level', async () => {
    const files = await createFrameFixture({
      '@frames/system/index.frame.json': SYSTEM,
      [LOGS]: {
        resources: {
          query_log: {
            enabled: true,
            inline_view: { query: { from: { '@expr/literal': 5 } } },
          },
        },
      } satisfies ResourcesFileDefinition,
    });
    const { diagnostics } = await files.store({}).validateAll();
    expect(diagnostics.errors.map(({ path, message }) => ({ path, message }))).toEqual([
      {
        path: LOGS,
        message: expect.stringContaining('Property "from" does not match schema.'),
      },
    ]);
  });

  it('reads an inline view again when the settings change during its first evaluation', async () => {
    const local = "merge('system', '^query_log(_[0-9]+)?$')";
    const files = await createFrameFixture({
      '@frames/system/index.frame.json': SYSTEM,
      [LOGS]: {
        resources: {
          query_log: {
            enabled: true,
            inline_view: {
              query: {
                '@expr/case': {
                  lookup: {
                    from: {
                      '@expr/get': {
                        from: {
                          '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } },
                        },
                        path: 'value',
                      },
                    },
                    null: { from: local },
                    default: { from: CLUSTER },
                  },
                },
              },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = files.store({});
    const relation = async () =>
      (await store.getViewNode('system')).relations.get('queries')!.relation;
    const first = relation();
    await files.write(
      DEPLOYMENT_SETTINGS_PATH,
      JSON.stringify({ db: { clickhouse: { cluster: null } } }),
    );
    // The view reads the settings file while the write replaces it, so the
    // first build fails on that read.
    await first.catch(() => undefined);
    await flush();
    expect(await relation()).toEqual({ query: { from: local } });
  });

  it('reads an inline view again when a template its query uses changes', async () => {
    const TEMPLATES = '@frames/system/sources.templates.json';
    const template = (from: string) => ({
      templates: { expressions: { source: { reference: { '@expr/literal': { from } } } } },
    });
    const files = await createFrameFixture({
      '@frames/system/index.frame.json': SYSTEM,
      [LOGS]: {
        resources: {
          query_log: {
            enabled: true,
            inline_view: { query: { '@expr/use': `${TEMPLATES}#/expr/source` } },
          },
        },
      } satisfies ResourcesFileDefinition,
      [TEMPLATES]: template('system.query_log'),
    });
    const store = files.store({});
    const relation = async () =>
      (await store.getViewNode('system')).relations.get('queries')!.relation;
    const before = await relation();
    await files.write(TEMPLATES, JSON.stringify(template(CLUSTER)));
    await flush();
    expect({ before, after: await relation() }).toEqual({
      before: { query: { from: 'system.query_log' } },
      after: { query: { from: CLUSTER } },
    });
  });
});
