import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALERT_RETIREMENT_CONTEXT_VERSION,
  type AlertRetirementContext,
} from '@noemata/frames/shared/workflows/detection/alert_compiler.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { ALL_CATALOG_FILES } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import { OBJECT_KINDS, type ObjectKind } from '@noemata/frames/shared/catalog/object_keys.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { planPublication } from '@noemata/cwd/deployment/publication';
import type {
  PublicationInstallation,
  PublishDraftOptions,
} from '@noemata/cwd/deployment/publication';
import { releaseServing, SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { readDraftState } from '@noemata/cwd/deployment/draft_state';
import {
  RequiredVersionBumpRefusedError,
  UnsupportedSchemaVersionError,
} from '@noemata/cwd/deployment/errors';
import { Table } from '@noemata/table/table.ts';
import { encodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import {
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
  ALERT_STATE_KEY,
} from '@noemata/frames/shared/workflows/detection/alert_state.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import { previewDeployment } from './preview_deployment.ts';
import { DraftConflictsError } from './preview_errors.ts';
import { publicationContents } from './publication_contents.ts';
import { publishDeployment, type PublishDeploymentOptions } from './publish_deployment.ts';
import { planWorkflows } from './plan_workflows.ts';
import { plannedRequiredVersionBump } from './planned_required_version_bump.ts';

const PAGE = '@frames/notes.md';

describe('publishDeployment', () => {
  let root: string;
  let checkout: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  /** Reads revisions below the served range, as `noemata publish` does. */
  let publisher: DeploymentHistory;
  let draft: DiskLayer;
  let trees: DiskRevisionTrees;
  let workflowStore: FileWorkflowStore;
  const install = vi.fn<NonNullable<PublishDraftOptions['install']>>();
  const activate = vi.fn<PublicationInstallation['activate']>(async () => {});
  const settle = vi.fn(async () => {});
  const release = vi.fn(async () => {});

  beforeEach(async () => {
    vi.clearAllMocks();
    install.mockResolvedValue({ activate, settle, release });
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-publish-route-'));
    checkout = join(root, 'checkout');
    const storage = {
      deployment: 'noemata',
      layers: createAreaLayers({
        coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
        files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
        areas: DEFAULT_FILE_STORE_AREAS,
      }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal: lifetime.signal,
    };
    trees = storage.trees;
    history = new DeploymentHistory({ ...storage, reads: 'serving' });
    workflowStore = new FileWorkflowStore({ layers: storage.layers, signal: lifetime.signal });
    publisher = new DeploymentHistory({ ...storage, reads: 'publishing' });
    draft = new DiskLayer({
      cwd: checkout,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    const initial = withHash({ path: PAGE, contents: { string: '# Notes' } });
    await put(PAGE, '# Notes');
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: [initial],
      author: { name: 'init' },
      message: 'Initialize',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, lifetime.signal);
    await draft.settle(
      { published: plan.tree(), deleted: [], revision: { at: plan.revision.id } },
      lifetime.signal,
    );
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  async function put(path: string, contents: string): Promise<void> {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await writeFile(join(checkout, path), contents);
  }

  function publish(
    options: Partial<
      Pick<
        PublishDeploymentOptions,
        | 'message'
        | 'dryRun'
        | 'validate'
        | 'onChecked'
        | 'signal'
        | 'bumpRequiredVersion'
        | 'history'
        | 'workflowStore'
      >
    > = {},
  ) {
    return publishDeployment({
      bumpRequiredVersion: false,
      draft,
      history,
      author: { name: 'jane', username: 'jane' },
      noemataVersion: '1.2.3',
      validate: true,
      credentials: null,
      install,
      resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      workflowStore: null,
      signal: lifetime.signal,
      ...options,
    });
  }

  /** Creates a plan entry for a workflow titled `Check`. */
  const change = (
    path: string,
    name: string,
    kind: 'added' | 'modified' | 'deleted',
    scheduling: 'enabled' | 'disabled' | null,
  ) => ({ ref: `${path}#${name}`, path, name, title: 'Check', kind, scheduling, retires: null });

  it('plans workflows from captured files despite later edits, deletions and additions', async () => {
    const path = '@frames/check.workflows.json';
    const removed = '@frames/removed.workflows.json';
    const template = '@frames/library.templates.json';
    const workflow = (enabled: boolean) =>
      JSON.stringify({
        workflows: {
          check: {
            title: 'Check',
            enabled,
            schedule: { every: '1m' },
            use: './library.templates.json#check',
          },
        },
      });
    await Promise.all([
      put(
        template,
        JSON.stringify({
          templates: {
            workflows: {
              check: {
                reference: { execute: { steps: [{ '@expr/literal': 1 }] } },
              },
            },
          },
        }),
      ),
      put(path, workflow(false)),
      put(removed, workflow(true)),
    ]);
    expect((await publish()).publication).toHaveProperty('published');
    await Promise.all([put(path, workflow(true)), rm(join(checkout, removed))]);
    const planned = await planPublication({
      draft,
      history,
      author: { name: 'test' },
      message: 'Enable check',
      noemataVersion: null,
      rewrite: null,
      schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
      conflicts: 'ours',
      contents: null,
      signal: lifetime.signal,
    });
    await Promise.all([
      put(path, workflow(false)),
      put(removed, workflow(true)),
      put('@frames/later.workflows.json', workflow(true)),
      rm(join(checkout, template)),
    ]);
    await planned.directory.refresh(lifetime.signal);
    const workflows = await planWorkflows(
      planned,
      history,
      resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      null,
      null,
      ALL_CATALOG_FILES,
      publicationContents(),
      lifetime.signal,
    );
    expect(workflows).toEqual({
      changes: [
        change(path, 'check', 'modified', 'enabled'),
        change(removed, 'check', 'deleted', 'disabled'),
      ],
      issues: [],
    });
    await history.publish(planned.plan, lifetime.signal);
    expect(await history.headID(lifetime.signal)).toBe(planned.plan.revision.id);
  });

  it('plans with one listing of the draft and one listing of the served tree', async () => {
    await put('@frames/checks.workflows.json', JSON.stringify({ workflows: {} }));
    const list = vi.spyOn(draft, 'list');
    const listTrees = vi.spyOn(trees, 'list');
    const planned = await planPublication({
      draft,
      history,
      author: { name: 'test' },
      message: 'Publish',
      noemataVersion: null,
      rewrite: null,
      schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
      conflicts: 'ours',
      contents: null,
      signal: lifetime.signal,
    });
    expect({
      changes: planned.plan.changes.map(({ path }) => path),
      draftListings: list.mock.calls.length,
      treeListings: listTrees.mock.calls.length,
    }).toEqual({
      changes: ['@frames/checks.workflows.json'],
      draftListings: 1,
      treeListings: 1,
    });
  });

  it('previews with one listing of the served tree and one read of every compared file', async () => {
    const changed = '@frames/checks.workflows.json';
    const retained = '@frames/kept.workflows.json';
    const workflow = (every: string) =>
      JSON.stringify({
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: { every },
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      });
    await Promise.all([put(changed, workflow('1m')), put(retained, workflow('5m'))]);
    expect((await publish()).publication).toHaveProperty('published');
    await put(changed, workflow('2m'));
    const listTrees = vi.spyOn(trees, 'list');
    const read = vi.spyOn(trees, 'read');
    const preview = await previewDeployment({
      draft,
      history,
      author: { name: 'jane', username: 'jane' },
      noemataVersion: '1.2.3',
      resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      credentials: null,
      selection: { changed: false, filter: ALL_CATALOG_FILES, kinds: OBJECT_KINDS },
      validate: false,
      tables: null,
      signal: lifetime.signal,
    });
    const reads = read.mock.calls.flatMap(([entries]) => entries.map(({ path }) => path)).sort();
    expect({
      workflows: preview.objects.workflows.map(({ ref, kind, changed_by }) => [
        ref,
        kind,
        changed_by,
      ]),
      treeListings: listTrees.mock.calls.length,
      reads,
    }).toEqual({
      workflows: [[`${changed}#check`, 'modified', [changed]]],
      treeListings: 1,
      reads: [...new Set(reads)],
    });
  });

  it('lists the changed table entries and compares the proposed entries with the catalog when a revision declares a table', async () => {
    const path = '@frames/logs/tables.resources.json';
    const compared: string[][] = [];
    const preview = async (kinds: readonly ObjectKind[] = OBJECT_KINDS) => {
      const { tables, objects } = await previewDeployment({
        draft,
        history,
        author: { name: 'jane', username: 'jane' },
        noemataVersion: '1.2.3',
        resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
        credentials: null,
        selection: { changed: false, filter: ALL_CATALOG_FILES, kinds },
        validate: false,
        tables: async (declarations) => {
          compared.push(declarations.map(({ resource, name }) => `${resource} ${name}`));
          return {
            refusals: [],
            notices: declarations.map(({ resource, name }) => ({
              resource,
              table: `default.${name}`,
              message: 'the table does not exist.',
            })),
            steps: [],
            adoptions: [],
            releases: [],
          };
        },
        signal: lifetime.signal,
      });
      return {
        tables: tables?.notices.map(({ table }) => table) ?? null,
        objects: objects.resources.map(({ ref, kind }) => `${kind} ${ref}`),
      };
    };
    await put(
      '@frames/logs/index.frame.json',
      JSON.stringify({
        view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
      }),
    );
    const undeclared = await preview();
    const declare = (columns: Record<string, { type: string }>) =>
      put(
        path,
        JSON.stringify({
          resources: { otel_logs: { enabled: true, table: { managed: false, columns } } },
        }),
      );
    await declare({ Body: { type: 'String' } });
    const proposed = await preview();
    const unselected = await preview(['workflows']);
    expect((await publish({ validate: false })).publication).toHaveProperty('published');
    await declare({ Body: { type: 'String' }, ServiceName: { type: 'String' } });
    const changed = await preview();
    await rm(join(checkout, path));
    const removed = await preview();
    const entry = `${path}#otel_logs`;
    expect({ undeclared, proposed, unselected, changed, removed, compared }).toEqual({
      undeclared: { tables: null, objects: [] },
      proposed: { tables: ['default.otel_logs'], objects: [`added ${entry}`] },
      unselected: { tables: null, objects: [] },
      changed: { tables: ['default.otel_logs'], objects: [`modified ${entry}`] },
      removed: { tables: [], objects: [`deleted ${entry}`] },
      compared: [[`${entry} otel_logs`], [`${entry} otel_logs`], []],
    });
  });

  it('plans additions, removals and enabled/schedule transitions without mutating the draft', async () => {
    const path = '@frames/checks.workflows.json';
    const active = {
      title: 'Check',
      enabled: true,
      schedule: { every: '1m' },
      execute: { steps: [{ '@expr/literal': 1 }] },
    };
    await put(
      path,
      JSON.stringify({
        workflows: {
          removed: active,
          stopped: active,
          manual: active,
          unchanged: active,
          started: { ...active, enabled: false },
        },
      }),
    );
    expect((await publish()).publication).toHaveProperty('published');
    await put(
      path,
      JSON.stringify({
        workflows: {
          added: active,
          stopped: { ...active, enabled: false },
          manual: { ...active, schedule: false },
          started: active,
          unchanged: { ...active, title: 'Edited' },
        },
      }),
    );
    const expected = {
      changes: [
        change(path, 'added', 'added', 'enabled'),
        change(path, 'manual', 'modified', 'disabled'),
        change(path, 'removed', 'deleted', 'disabled'),
        change(path, 'started', 'modified', 'enabled'),
        change(path, 'stopped', 'modified', 'disabled'),
        { ...change(path, 'unchanged', 'modified', null), title: 'Edited' },
      ],
      issues: [],
    };
    const before = {
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    };
    expect((await publish({ dryRun: true })).workflows).toEqual(expected);
    expect({
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    }).toEqual(before);
    expect((await publish()).workflows).toEqual(expected);
    expect((await publish({ dryRun: true })).workflows).toEqual({
      changes: [],
      issues: [],
    });
  });

  it('excludes local workflows and resolves standalone workflow overrides', async () => {
    const active = {
      title: 'Check',
      enabled: true,
      schedule: { every: '1m' },
      execute: { steps: [{ '@expr/literal': 1 }] },
    };
    await Promise.all([
      put('@frames/.local/check.workflows.json', JSON.stringify({ workflows: { local: active } })),
      put('@frames/service.frame.json', JSON.stringify({ view: { tables: {} } })),
      put('@frames/service.workflows.json', JSON.stringify({ workflows: { check: active } })),
      put(
        '@frames/service.workflows.overrides.json',
        JSON.stringify({ workflows: { check: { enabled: false } } }),
      ),
    ]);
    expect((await publish({ dryRun: true })).workflows).toEqual({
      changes: [change('@frames/service.workflows.json', 'check', 'added', null)],
      issues: [],
    });
  });

  it('resolves template-backed workflows before comparing enabled state', async () => {
    const path = '@frames/check.workflows.json';
    const workflow = (enabled: boolean) =>
      JSON.stringify({
        workflows: {
          check: {
            title: 'Check',
            enabled,
            schedule: { every: '1m' },
            use: './library.templates.json#check',
          },
        },
      });
    await Promise.all([
      put(
        '@frames/library.templates.json',
        JSON.stringify({
          templates: {
            workflows: {
              check: {
                reference: { execute: { steps: [{ '@expr/literal': 1 }] } },
              },
            },
          },
        }),
      ),
      put(path, workflow(false)),
    ]);
    expect((await publish()).publication).toHaveProperty('published');
    await put(path, workflow(true));
    expect((await publish({ dryRun: true })).workflows).toEqual({
      changes: [change(path, 'check', 'modified', 'enabled')],
      issues: [],
    });
  });

  it('reports unreadable definitions without turning them into disables', async () => {
    const path = '@frames/checks.workflows.json';
    await put(
      path,
      JSON.stringify({
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: { every: '1m' },
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    );
    expect((await publish()).publication).toHaveProperty('published');
    await put(path, '{ broken json');
    const result = await publish({ dryRun: true });
    expect(result.publication).toHaveProperty('invalid');
    expect(result.workflows).toEqual({
      changes: [],
      issues: [
        {
          revision: 'proposed',
          path,
          message: expect.stringContaining('The file is not valid JSON'),
        },
      ],
    });
  });

  it('compares a served revision that fails the current schema', async () => {
    const inline = '@frames/inline.workflows.json';
    const templated = '@frames/templated.workflows.json';
    const template = '@frames/library.templates.json';
    const invalid = [{ '@expr/workflow_state': 'presence' }];
    const valid = [{ '@expr/literal': 1 }];
    const files = (steps: unknown[], enabled: boolean) => [
      put(
        template,
        JSON.stringify({
          templates: { workflows: { check: { reference: { execute: { steps } } } } },
        }),
      ),
      put(
        templated,
        JSON.stringify({
          workflows: {
            check: {
              title: 'Check',
              enabled: true,
              schedule: { every: '1m' },
              use: './library.templates.json#check',
            },
          },
        }),
      ),
      put(
        inline,
        JSON.stringify({
          workflows: {
            check: {
              title: 'Check',
              enabled,
              schedule: { every: '1m' },
              execute: { steps },
            },
          },
        }),
      ),
    ];
    const plan = () =>
      planPublication({
        draft,
        history,
        author: { name: 'test' },
        message: 'Publish',
        noemataVersion: null,
        rewrite: null,
        schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
        conflicts: 'ours',
        contents: null,
        signal: lifetime.signal,
      });
    await Promise.all(files(invalid, true));
    // Publish the old definition directly to model a revision from before a schema change.
    await history.publish((await plan()).plan, lifetime.signal);
    await Promise.all(files(valid, false));
    const workflows = await planWorkflows(
      await plan(),
      history,
      resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      null,
      null,
      ALL_CATALOG_FILES,
      publicationContents(),
      lifetime.signal,
    );
    expect(workflows).toEqual({
      changes: [
        change(inline, 'check', 'modified', 'disabled'),
        change(templated, 'check', 'modified', null),
      ],
      issues: [],
    });
  });

  it('reports a served file that cannot be read', async () => {
    const path = '@frames/checks.workflows.json';
    const plan = () =>
      planPublication({
        draft,
        history,
        author: { name: 'test' },
        message: 'Publish',
        noemataVersion: null,
        rewrite: null,
        schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
        conflicts: 'ours',
        contents: null,
        signal: lifetime.signal,
      });
    await put(path, '{ broken json');
    await history.publish((await plan()).plan, lifetime.signal);
    await put(
      path,
      JSON.stringify({
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: { every: '1m' },
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    );
    const workflows = await planWorkflows(
      await plan(),
      history,
      resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      null,
      null,
      ALL_CATALOG_FILES,
      publicationContents(),
      lifetime.signal,
    );
    expect(workflows).toEqual({
      changes: [],
      issues: [
        {
          revision: 'served',
          path,
          message: expect.stringContaining('The file is not valid JSON'),
        },
      ],
    });
  });

  it('reports the alerts a deletion retires and records the deletion on the position', async () => {
    const path = '@frames/rules.workflows.json';
    const ref = `${path}#rule`;
    await put(
      path,
      JSON.stringify({
        workflows: {
          rule: {
            title: 'Rule',
            enabled: true,
            schedule: { every: '1m' },
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    );
    expect(await publish()).toHaveProperty('publication.published');
    const [unadmitted] = await workflowStore.read([ref]);
    const [admitted] = await workflowStore.admit([
      {
        position: workflowStoreValue(unadmitted!),
        occurrence: '2026-10-14T10:00:00.000Z',
        version: 1,
      },
    ]);
    await workflowStore.commit([
      {
        position: workflowStoreValue(admitted!),
        signal: lifetime.signal,
        state: {
          entries: {
            [ALERT_STATE_KEY]: encodeStepValue(Table.fromDocuments([{ level: 'critical' }])),
            [ALERT_RETIREMENT_CONTEXT_KEY]: encodeStepValue({
              version: ALERT_RETIREMENT_CONTEXT_VERSION,
              detection: {
                threshold: {
                  from: 'events',
                  value: 'value',
                  alert: { levels: { critical: { above: 1 } } },
                },
              },
              observedRoute: null,
              aggregateScalars: [],
              workflowFrame: null,
            } satisfies AlertRetirementContext),
            [ALERT_RETIREMENT_EVALUATION_KEY]: encodeStepValue(Table.fromDocuments([])),
          },
        },
        continuation: null,
        catchUpFrom: null,
      },
    ]);
    await rm(join(checkout, path));
    const retires = { reason: 'deleted', firing: 1, left_open: 0 };
    const preview = await publish({ dryRun: true, workflowStore });
    expect(preview.workflows?.changes).toMatchObject([{ ref, kind: 'deleted', retires }]);
    expect(preview.deletions).toBeNull();
    const published = await publish({ workflowStore });
    expect(published.workflows?.changes).toMatchObject([{ ref, kind: 'deleted', retires }]);
    expect(published.deletions).toEqual({ recorded: [ref], failed: [] });
    const revision =
      'published' in published.publication ? published.publication.published.revision.id : null;
    expect(workflowStoreValue((await workflowStore.read([ref]))[0]!).deleted).toEqual({
      revision,
      title: 'Rule',
    });
  });

  it('uses shared defaults and installs resources before publishing', async () => {
    await put(PAGE, '# Updated');
    const { publication, checkReport } = await publish();
    expect(publication).toHaveProperty('published');
    const revision = await history.revision(
      (await history.headID(lifetime.signal))!,
      lifetime.signal,
    );
    expect(revision).toMatchObject({
      message: 'Publish',
      author: { name: 'jane', username: 'jane' },
      noemata_version: '1.2.3',
      generation: 1,
    });
    expect(checkReport).toEqual({ ok: true, issues: [] });
    expect(install).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it('warns when publication will add $schema and writes the key to the draft', async () => {
    const path = '@frames/checks.templates.json';
    await put(path, '{\n  "templates": {}\n}\n');
    const { publication, checkReport } = await publish();
    expect({
      published: 'published' in publication,
      issues: checkReport?.issues.map(({ path, severity, message }) => ({
        path,
        severity,
        message,
      })),
      checkout: await readFile(join(checkout, path), 'utf-8'),
      // The draft and the revision hold the same file, so nothing is left to publish.
      again: Object.keys((await publish()).publication),
    }).toEqual({
      published: true,
      issues: [
        {
          path,
          severity: 'warning',
          message: 'This file has no `$schema` key. Publishing adds it.',
        },
      ],
      checkout: '{\n  "$schema": "../.data/schemas/templates.json",\n  "templates": {}\n}\n',
      again: ['unchanged'],
    });
  });

  it('refuses static errors before installation', async () => {
    await put('@frames/broken.frame.json', '{ not json');
    const { publication, checkReport } = await publish();
    expect(publication).toHaveProperty('invalid');
    expect(checkReport).toMatchObject({
      ok: false,
      issues: [{ target: 'broken', severity: 'error', state: null }],
    });
    expect(install).not.toHaveBeenCalled();
  });

  it('skips validation without skipping resource installation', async () => {
    await put('@frames/broken.frame.json', '{ not json');
    const result = await publish({ validate: false });
    expect(result.publication).toHaveProperty('published');
    expect(result.checkReport).toBeNull();
    expect(install).toHaveBeenCalledOnce();
  });

  it('only plans resources during a dry run and preserves the draft and head', async () => {
    const before = await history.headID(lifetime.signal);
    await put(PAGE, '# Updated');
    const result = await publish({ dryRun: true });
    expect(result.publication).toHaveProperty('planned');
    expect(install.mock.calls[0]?.[2]).toBe('plan');
    expect(activate).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(await history.headID(lifetime.signal)).toBe(before);
    expect((await publish()).publication).toHaveProperty('published');
  });

  it('repairs unchanged revisions without validating', async () => {
    const before = await history.headID(lifetime.signal);
    const result = await publish();
    expect(result.publication).toHaveProperty('unchanged');
    expect(result.checkReport).toBeNull();
    expect(settle).toHaveBeenCalledOnce();
    expect(await history.headID(lifetime.signal)).toBe(before);
  });

  it('does not validate or install until conflicting paths are resolved', async () => {
    await put(PAGE, '# Mine');
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(lifetime.signal),
        content: [withHash({ path: PAGE, contents: { string: '# Theirs' } })],
        author: { name: 'bob' },
        message: 'Elsewhere',
        noemataVersion: null,
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      lifetime.signal,
    );
    const refused = await publish();
    const dryRun = await publish({ dryRun: true });
    expect({ refused: refused.publication, dryRun: dryRun.publication }).toMatchObject({
      refused: { conflicted: { conflicts: [{ path: PAGE, kind: 'both-edited' }] } },
      dryRun: { conflicted: { conflicts: [{ path: PAGE, kind: 'both-edited' }] } },
    });
    expect(refused.workflows).toBeNull();
    expect(refused.checkReport).toBeNull();
    expect(install).not.toHaveBeenCalled();
    // A preview refuses a draft with conflicts before comparing anything.
    await expect(
      previewDeployment({
        draft,
        history,
        author: { name: 'jane', username: 'jane' },
        noemataVersion: '1.2.3',
        resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
        credentials: null,
        selection: { changed: false, filter: ALL_CATALOG_FILES, kinds: OBJECT_KINDS },
        validate: true,
        tables: null,
        signal: lifetime.signal,
      }),
    ).rejects.toSatisfy((error) => DraftConflictsError.is(error) && error.paths.join() === PAGE);
    expect(install).not.toHaveBeenCalled();
  });

  it('refuses to preview over a served revision this build does not serve', async () => {
    const base = await publisher.snapshot(lifetime.signal);
    await publisher.publish(
      new DeploymentPlan({
        base,
        content: [...base.content.entries.values()].map(({ path, hash }) => ({ path, hash })),
        author: { name: 'old' },
        message: 'Old build',
        noemataVersion: null,
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.oldest - 1 },
      }),
      lifetime.signal,
    );
    await put(PAGE, '# Updated');
    await expect(
      previewDeployment({
        draft,
        history: publisher,
        author: { name: 'jane', username: 'jane' },
        noemataVersion: '1.2.3',
        resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
        credentials: null,
        selection: { changed: false, filter: ALL_CATALOG_FILES, kinds: OBJECT_KINDS },
        validate: false,
        tables: null,
        signal: lifetime.signal,
      }),
    ).rejects.toSatisfy((error) => UnsupportedSchemaVersionError.is(error));
  });

  it('propagates installation failures and releases an acquired installation', async () => {
    await put(PAGE, '# Updated');
    const before = await history.headID(lifetime.signal);
    const error = new Error('cannot activate');
    activate.mockRejectedValueOnce(error);
    await expect(publish()).rejects.toBe(error);
    expect(await history.headID(lifetime.signal)).toBe(before);
    expect(release).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
  });

  it('keeps a published head when resource convergence fails', async () => {
    await put(PAGE, '# Updated');
    const before = await history.headID(lifetime.signal);
    const error = new Error('cannot converge');
    settle.mockRejectedValueOnce(error);
    await expect(publish()).rejects.toBe(error);
    expect(await history.headID(lifetime.signal)).not.toBe(before);
    expect(release).toHaveBeenCalledOnce();
  });

  it('cancels installation with the host lifetime and releases it', async () => {
    await put(PAGE, '# Updated');
    const before = await history.headID(lifetime.signal);
    const publication = new AbortController();
    activate.mockImplementationOnce(async (signal) => {
      publication.abort();
      signal.throwIfAborted();
    });
    try {
      await expect(publish({ signal: publication.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(release).toHaveBeenCalledOnce();
      expect(await history.headID(lifetime.signal)).toBe(before);
    } finally {
      publication.abort();
    }
  });

  describe('over a deployment behind the schema version', () => {
    const own = { ...SERVED_SCHEMA_VERSIONS };
    /** The served revision records `own.newest`, whose snapshot the build holds. */
    beforeEach(() => {
      Object.assign(SERVED_SCHEMA_VERSIONS, { newest: own.newest + 1, oldest: own.newest });
    });
    afterEach(() => {
      Object.assign(SERVED_SCHEMA_VERSIONS, own);
    });
    const served = async () => (await history.snapshot(lifetime.signal)).revision?.schema_version;
    const statusBump = async () =>
      plannedRequiredVersionBump({
        draft,
        history,
        state: await readDraftState({ draft, history, signal: lifetime.signal }),
        signal: lifetime.signal,
      });

    it('keeps the served version for files the served schemas accept, and with force', async () => {
      await put('@frames/a.templates.json', '{ "templates": {} }');
      expect(await statusBump()).toBeNull();
      const accepted = await publish();
      await put('@frames/a.templates.json', '{ "templates": {}, "unknown_field": true }');
      const forced = await publish({ validate: false });
      expect({
        accepted: 'published' in accepted.publication && accepted.publication.published.bump,
        forced: 'published' in forced.publication && forced.publication.published.bump,
        served: await served(),
      }).toEqual({ accepted: null, forced: null, served: own.newest });
    });

    it('refuses a bump before validation, and validation refuses the file after confirmation', async () => {
      await put('@frames/a.templates.json', '{ "templates": {}, "unknown_field": true }');
      const bump = {
        raised: {
          from: { schemaVersion: own.newest, noemataVersion: releaseServing(own.newest) },
          to: { schemaVersion: own.newest + 1, noemataVersion: releaseServing(own.newest + 1) },
        },
      };
      expect(await statusBump()).toEqual(bump);
      const refused = await publish().catch((error: unknown) => error);
      expect(RequiredVersionBumpRefusedError.is(refused) && refused.bump).toEqual(bump);
      // This build's schemas are the served version's, so they reject the file too.
      const confirmed = await publish({ bumpRequiredVersion: true });
      expect({
        outcome: Object.keys(confirmed.publication),
        bump: 'invalid' in confirmed.publication && confirmed.publication.invalid.bump,
        served: await served(),
      }).toEqual({ outcome: ['invalid'], bump, served: own.newest });
    });
  });

  describe('over a head below the oldest served schema version', () => {
    const own = { ...SERVED_SCHEMA_VERSIONS };
    /** The served revision records `own.newest`; the test raises the served range above it. */
    const raise = () => {
      Object.assign(SERVED_SCHEMA_VERSIONS, { newest: own.newest + 2, oldest: own.newest + 1 });
    };
    afterEach(() => {
      Object.assign(SERVED_SCHEMA_VERSIONS, own);
    });
    const outcome = async (options: Parameters<typeof publish>[0]) => {
      try {
        const { publication } = await publish({ history: publisher, ...options });
        return 'published' in publication
          ? { published: publication.published.revision.schema_version }
          : { outcome: Object.keys(publication) };
      } catch (error) {
        if (RequiredVersionBumpRefusedError.is(error)) {
          return { refused: 'raised' in error.bump ? error.bump.raised.to.schemaVersion : null };
        }
        throw error;
      }
    };

    it('serving refuses the head, and a publication replaces it once the bump is allowed', async () => {
      const head = await history.headID(lifetime.signal);
      raise();
      await put(PAGE, '# Edited');

      expect({
        servingHead: await history.headID(lifetime.signal).catch(UnsupportedSchemaVersionError.is),
        servingRevision: await history
          .revision(head!, lifetime.signal)
          .catch(UnsupportedSchemaVersionError.is),
        withoutBump: await outcome({}),
        withBump: await outcome({ bumpRequiredVersion: true }),
        // Serving mode accepts the replacement revision.
        served: (await history.snapshot(lifetime.signal)).revision?.schema_version,
      }).toEqual({
        servingHead: true,
        servingRevision: true,
        withoutBump: { refused: own.newest + 2 },
        withBump: { published: own.newest + 2 },
        served: own.newest + 2,
      });
    });

    it('replaces the head when the draft has no file changes', async () => {
      raise();

      expect({
        withoutBump: await outcome({}),
        withBump: await outcome({ bumpRequiredVersion: true }),
        served: (await history.snapshot(lifetime.signal)).revision?.schema_version,
      }).toEqual({
        withoutBump: { refused: own.newest + 2 },
        withBump: { published: own.newest + 2 },
        served: own.newest + 2,
      });
    });

    it('records the oldest served version for a forced publication', async () => {
      raise();
      await put(PAGE, '# Edited');

      expect({
        withoutBump: await outcome({ validate: false }),
        withBump: await outcome({ validate: false, bumpRequiredVersion: true }),
      }).toEqual({
        withoutBump: { refused: own.newest + 1 },
        withBump: { published: own.newest + 1 },
      });
    });

    it('blocks the publication when the draft keeps a file the current schemas reject', async () => {
      const kept = '@frames/kept.templates.json';
      await put(kept, '{ "templates": {}, "unknown_field": true }');
      // Publish the file directly to model a revision from before the schema change.
      const { plan } = await planPublication({
        draft,
        history,
        author: { name: 'test' },
        message: 'Publish',
        noemataVersion: null,
        rewrite: null,
        schema: async () => ({ schema_version: own.newest }),
        conflicts: 'ours',
        contents: null,
        signal: lifetime.signal,
      });
      await history.publish(plan, lifetime.signal);
      await draft.settle(
        { published: plan.tree(), deleted: [], revision: { at: plan.revision.id } },
        lifetime.signal,
      );
      raise();
      await put(PAGE, '# Edited');

      expect(await outcome({ bumpRequiredVersion: true })).toEqual({ outcome: ['invalid'] });
    });

    it('refuses a head above the newest served version', async () => {
      Object.assign(SERVED_SCHEMA_VERSIONS, { newest: own.newest - 1, oldest: own.newest - 1 });

      await expect(publisher.headID(lifetime.signal)).rejects.toSatisfy(
        UnsupportedSchemaVersionError.is,
      );
    });
  });
});
