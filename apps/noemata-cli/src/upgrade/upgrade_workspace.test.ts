import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { withHash } from '@noemata/cwd/file_system';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { revisionSchemaOf } from '@noemata/deployment/schema_versions/revision_schema.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import type { PublicationInstall } from '../resource/with_project_resources.ts';
import { AdoptionPolicy } from '../resource/confirm_adoption.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { installFramePacks } from '../init/install_frame_packs.ts';
import { syncPackFiles } from '../init/sync_pack_files.ts';
import { writeServiceConfigs } from '../services/write_service_configs.ts';
import { corePackEntries } from '../init/core_pack.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { ensureSessionTable } from '../project/deployment/ensure_session_table.ts';
import { readUpgradeFiles } from './staged_files.ts';
import type { UpgradeReview } from './upgrade_review.ts';
import { upgradeWorkspace } from './upgrade_workspace.ts';
import { UPGRADE_SCRIPTS } from './migration_registry.ts';

vi.mock('../init/integration_contributions.ts', () => ({ resolveProjectIntegrations: vi.fn() }));
vi.mock('../init/core_pack.ts', () => ({ corePackEntries: vi.fn() }));
vi.mock('../services/write_service_configs.ts', () => ({ writeServiceConfigs: vi.fn() }));
vi.mock('../project/deployment/ensure_session_table.ts', () => ({ ensureSessionTable: vi.fn() }));
/** A table without an owner that the planned publication adopts, or `null` for none. */
const unowned = vi.hoisted((): { table: string | null } => ({ table: null }));
vi.mock('../resource/with_project_resources.ts', async () => {
  const { TableAdoptionRequiredError } =
    await import('@noemata/clickhouse/shared/db/resources/resource_install_errors.ts');
  return {
    withPublicationResources: async <T>(
      _options: unknown,
      fn: (install: PublicationInstall) => Promise<T>,
    ) =>
      fn((adoption) => async () => {
        const { table } = unowned;
        if (table !== null && !('all' in adoption) && !adoption.tables.has(table)) {
          throw new TableAdoptionRequiredError('noemata', [table]);
        }
        return { activate: async () => {}, settle: async () => {}, release: async () => {} };
      }),
  };
});

describe('workspace upgrades', () => {
  let root: string;
  let project: Project;
  let lifetime: AbortController;
  const logger = SILENT_LOGGER;
  const ids = UPGRADE_SCRIPTS.map(({ id }) => id);
  const withHistory = <T>(fn: Parameters<typeof withProjectDeployment<T>>[1]) =>
    withProjectDB({ project, logger }, (db) =>
      withProjectDeployment({ db, reads: 'publishing', signal: lifetime.signal }, fn),
    );
  const confirm = vi.fn<() => Promise<boolean>>();
  const confirmAdoption = vi.fn<(refusal: TableAdoptionRequiredError) => Promise<boolean>>();
  const reviews: UpgradeReview[] = [];
  /** Asks about adoptions when confirmation is available, including in dry runs. */
  const upgrade = (
    dryRun = false,
    confirmWorkflowsStopped = true,
    adoption = new AdoptionPolicy(false, confirmAdoption),
  ) =>
    upgradeWorkspace({
      project,
      logger,
      dryRun,
      verbose: false,
      onStatus: () => {},
      confirmWorkflowsStopped,
      adoption,
      signal: lifetime.signal,
      onChecked: async () => {},
      onPlanned: (_result, _scripts, review) => {
        reviews.push(review);
      },
      confirm,
    });

  describe('a table without an owner', () => {
    beforeEach(() => {
      unowned.table = 'default.otel_logs';
    });
    afterEach(() => {
      unowned.table = null;
    });

    it('asks about dry-run adoptions, leaves declined plans unchanged, and applies approved upgrades', async () => {
      const head = () => withHistory(({ history }) => history.headID(lifetime.signal));
      const before = await head();
      const failure = (run: Promise<unknown>) =>
        run.then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : error),
        );
      confirmAdoption.mockResolvedValueOnce(false);
      const dryRunDeclined = await failure(upgrade(true));
      confirmAdoption.mockResolvedValueOnce(true);
      const dryRunApproved = await upgrade(true);
      confirmAdoption.mockResolvedValueOnce(false);
      const declined = await failure(upgrade());
      const unchanged =
        (await head()) === before && !vi.mocked(ensureSessionTable).mock.calls.length;
      confirmAdoption.mockResolvedValueOnce(true);
      const approved = await upgrade();
      expect({
        dryRunDeclined,
        dryRunApplied: dryRunApproved.applied,
        declined,
        unchanged,
        asked: confirmAdoption.mock.calls.map(([refusal]) => refusal.tables),
        applied: approved.applied,
      }).toEqual({
        dryRunDeclined: expect.stringContaining('`--adopt-tables`'),
        dryRunApplied: false,
        declined: expect.stringContaining('`--adopt-tables`'),
        unchanged: true,
        asked: Array.from({ length: 4 }, () => ['default.otel_logs']),
        applied: true,
      });
    });

    it('fails a dry run that may not ask, as the upgrade does', async () => {
      await expect(upgrade(true, true, new AdoptionPolicy(false, null))).rejects.toThrow(
        '`--adopt-tables`',
      );
    });

    it('applies with --adopt-tables without asking', async () => {
      expect((await upgrade(false, true, new AdoptionPolicy(true, null))).applied).toBe(true);
      expect(confirmAdoption).not.toHaveBeenCalled();
    });
  });

  it('requires a pause for pending local workflow migrations after the shared deployment upgrades', async () => {
    await upgrade();
    await fs.rm(path.join(project.dir, '.data/upgrade.json'));
    const localDir = path.join(project.dir, '@frames/.local');
    await fs.mkdir(localDir, { recursive: true });
    await fs.writeFile(
      path.join(localDir, 'probe.workflows.json'),
      JSON.stringify({
        workflows: {
          probe: {
            title: 'Local probe',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    );
    confirm.mockClear();
    reviews.length = 0;
    await expect(upgrade(true, false)).rejects.toThrow('--confirm-workflows-stopped');
    await expect(upgrade(false, false)).rejects.toThrow('--confirm-workflows-stopped');
    // Both show the plan, and the upgrade refuses before it asks for approval.
    expect({ reviews: reviews.length, confirmed: confirm.mock.calls.length }).toEqual({
      reviews: 2,
      confirmed: 0,
    });
    expect((await upgrade(true, true)).applied).toBe(false);
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    reviews.length = 0;
    confirm.mockResolvedValue(true);
    vi.stubEnv('NOEMATA_USERNAME', 'operator');
    vi.stubEnv('NOEMATA_PASSWORD', '');
    lifetime = new AbortController();
    root = await fs.mkdtemp(path.join(tmpdir(), 'noemata-upgrade-test-'));
    project = {
      name: 'test',
      dir: path.join(root, 'project'),
      config: { fs: { local: {} }, db: { clickhouse: { binary: {} } } },
      local: {},
      worktreeName: null,
    };
    vi.mocked(resolveProjectIntegrations).mockResolvedValue({
      integrations: [],
      enabled: [],
      problems: [],
    });
    vi.mocked(corePackEntries).mockReturnValue([]);
    await fs.mkdir(project.dir, { recursive: true });
    await fs.writeFile(path.join(project.dir, 'noemata.json'), JSON.stringify(project.config));
    const file = withHash({ path: 'published.md', contents: { string: 'published' } });
    await fs.writeFile(path.join(project.dir, file.path), file.contents.string);
    const initial = await withHistory(async ({ history }) => {
      await history.publish(
        new DeploymentPlan({
          base: await history.snapshot(lifetime.signal),
          content: [file],
          author: { name: 'operator' },
          message: 'Initial',
          noemataVersion: 'test',
          schema: { schema_version: 5 },
        }),
        lifetime.signal,
      );
      return history.headID(lifetime.signal);
    });
    await checkoutDraft(project.dir, lifetime.signal).settle(
      { published: [file], deleted: [], revision: { at: initial } },
      lifetime.signal,
    );
    await fs.writeFile(path.join(project.dir, 'unpublished.md'), 'local draft');
  });

  afterEach(async () => {
    lifetime.abort();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('plans without recording completion or applying storage changes', async () => {
    const before = await withHistory(({ history }) => history.headID(lifetime.signal));
    // The deployment and the workspace hold no settings file, so the upgrade adds it to both.
    expect(await upgrade(true)).toEqual({
      shared: ['.settings.json', 'unpublished.md'],
      local: ['.settings.json'],
      applied: false,
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(reviews[0]?.publicationDiff).toContain('+local draft');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(before);
    await expect(fs.readFile(path.join(project.dir, '.data/upgrade.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });

  it('records completion, publishes reviewed drafts, and retries without another revision', async () => {
    await upgrade();
    const first = await withHistory(({ history }) => history.snapshot(lifetime.signal));
    expect({
      migrations: first.revision?.migrations,
      version: first.revision?.schema_version,
      author: first.revision?.author,
      files: [...first.content.entries.keys()],
      // The checkout was at the upgraded revision, so it is at the upgrade's revision now.
      tracked: await checkoutDraft(project.dir, lifetime.signal).revision(lifetime.signal),
    }).toEqual({
      migrations: ids,
      // The upgrade records the lowest served version whose schemas accept the files.
      version: SERVED_SCHEMA_VERSIONS.oldest,
      author: { name: 'operator', username: 'operator' },
      files: ['.settings.json', 'published.md', 'unpublished.md'],
      tracked: first.revision?.id,
    });
    expect(
      JSON.parse(await fs.readFile(path.join(project.dir, '.data/upgrade.json'), 'utf8')),
    ).toEqual({ migrations: ids });
    await fs.rm(path.join(project.dir, '.data/upgrade.json'));
    await upgrade();
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(
      first.revision?.id,
    );
    expect(await fs.readFile(path.join(project.dir, 'unpublished.md'), 'utf8')).toBe('local draft');
    expect(
      (await checkoutDraft(project.dir, lifetime.signal).bases(lifetime.signal)).has(
        'unpublished.md',
      ),
    ).toBe(true);
  });

  it('reports workflows that are still initializing and discards their progress on application', async () => {
    const ref = '@frames/detectors.workflows.json#new_service';
    const state = { entries: { seed: { value: 42 } } };
    const withStore = <T>(fn: (store: FileWorkflowStore) => Promise<T>) =>
      withHistory(({ areaLayers }) =>
        fn(new FileWorkflowStore({ layers: areaLayers, signal: lifetime.signal })),
      );
    const saved = () =>
      withStore(async (store) => {
        const [position] = await store.list();
        return {
          continuing: position!.continuing,
          saved: workflowStoreValue((await store.load([position!]))[0]!),
        };
      });
    const continuation = { definitionHash: 'hash', window: null, completed: [], progress: state };
    await withStore(async (store) => {
      const position = workflowStoreValue((await store.read([ref]))[0]!);
      const admitted = workflowStoreValue(
        (await store.admit([{ position, occurrence: new Date().toISOString(), version: 1 }]))[0]!,
      );
      await store.commit([
        { position: admitted, state, continuation, catchUpFrom: null, signal: lifetime.signal },
      ]);
    });

    const planned = await upgrade(true);
    const afterDryRun = await saved();
    const applied = await upgrade();
    expect({
      planned: planned.applied,
      reviewed: reviews.map(({ initializing }) => initializing),
      afterDryRun,
      applied: applied.applied,
      afterUpgrade: await saved(),
    }).toEqual({
      planned: false,
      reviewed: [[ref], [ref]],
      afterDryRun: { continuing: true, saved: { state, continuation, catchUpFrom: null } },
      applied: true,
      afterUpgrade: { continuing: false, saved: { state, continuation: null, catchUpFrom: null } },
    });
  });

  it('validates resource expressions against the settings of the proposed revision', async () => {
    const file = '@frames/system/sources.resources.json';
    await fs.mkdir(path.dirname(path.join(project.dir, file)), { recursive: true });
    await fs.writeFile(
      path.join(project.dir, '@frames/system/index.frame.json'),
      JSON.stringify({ view: { tables: { source: { table: { from: 'cluster_source' } } } } }),
    );
    await fs.writeFile(
      path.join(project.dir, file),
      JSON.stringify({
        resources: {
          cluster_source: {
            enabled: true,
            inline_view: {
              query: {
                from: {
                  '@expr/get': {
                    from: {
                      '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } },
                    },
                    path: 'value',
                  },
                },
              },
            },
          },
        },
      }),
    );
    expect((await upgrade(true)).shared).toContain(file);
  });

  it('leaves both completion records untouched after validation fails', async () => {
    await fs.mkdir(path.join(project.dir, '@frames'), { recursive: true });
    await fs.writeFile(path.join(project.dir, '@frames/broken.frame.json'), '{');
    const before = await withHistory(({ history }) => history.headID(lifetime.signal));
    await expect(upgrade()).rejects.toThrow();
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(before);
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });

  it("writes this build's schemas before validation fails", async () => {
    await fs.mkdir(path.join(project.dir, '@frames'), { recursive: true });
    await fs.writeFile(path.join(project.dir, '@frames/broken.frame.json'), '{');
    await expect(upgrade(true)).rejects.toThrow('Workspace validation failed');
    expect(await fs.readdir(path.join(project.dir, '.data/schemas'))).toContain('project.json');
  });

  it('keeps the schemas of a workspace that a newer build upgraded', async () => {
    await fs.mkdir(path.join(project.dir, '.data'), { recursive: true });
    await fs.writeFile(
      path.join(project.dir, '.data/upgrade.json'),
      JSON.stringify({ migrations: [...ids, '2099-01-01-future'] }),
    );
    await expect(upgrade(true)).rejects.toThrow();
    await expect(fs.readdir(path.join(project.dir, '.data/schemas'))).rejects.toThrow('ENOENT');
  });

  it('refuses ambiguous row links added to an unchanged tracked file after a shared upgrade', async () => {
    const from = { '@expr/from_rows': [] };
    const page = { title: 'Rows', page: { '@block/table': { from } } };
    const file = withHash({
      path: '@frames/rows.page.json',
      contents: { string: JSON.stringify(page) },
    });
    const frame = withHash({
      path: '@frames/rows.frame.json',
      contents: { string: JSON.stringify({ view: { tables: {} } }) },
    });
    await fs.mkdir(path.join(project.dir, '@frames'));
    await Promise.all(
      [file, frame].map((file) =>
        fs.writeFile(path.join(project.dir, file.path), file.contents.string),
      ),
    );
    await withHistory(async ({ history }) => {
      const base = await history.snapshot(lifetime.signal);
      await history.publish(
        new DeploymentPlan({
          base,
          content: [...base.content.entries.values(), file, frame],
          author: { name: 'operator' },
          message: 'Historical table',
          noemataVersion: 'test',
          schema: { schema_version: 5 },
        }),
        lifetime.signal,
      );
    });
    await checkoutDraft(project.dir, lifetime.signal).settle(
      { published: [file, frame], deleted: [], revision: { at: null } },
      lifetime.signal,
    );
    const link = { to: 'https://example.com/details' };
    const edited = JSON.stringify({ ...page, page: { '@block/table': { from, link } } });
    await fs.writeFile(path.join(project.dir, file.path), edited);
    const shared = await withHistory(async ({ history }) => {
      const base = await history.snapshot(lifetime.signal);
      return history.publish(
        new DeploymentPlan({
          base,
          content: [...base.content.entries.values()],
          author: { name: 'other' },
          message: 'Upgrade from another checkout',
          noemataVersion: 'test',
          schema: revisionSchemaOf(SERVED_SCHEMA_VERSIONS.newest),
          migrations: ids,
        }),
        lifetime.signal,
      );
    });

    await expect(upgrade()).rejects.toThrow('no recorded source version');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(shared.id);
    expect(await fs.readFile(path.join(project.dir, file.path), 'utf8')).toBe(edited);
    expect(ensureSessionTable).not.toHaveBeenCalled();
    await expect(fs.readFile(path.join(project.dir, '.data/upgrade.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const resolved = JSON.stringify({
      ...page,
      page: { '@block/table': { from, row_trigger: { link } } },
    });
    await fs.writeFile(path.join(project.dir, file.path), resolved);
    await upgrade();
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).not.toBe(shared.id);
    expect(await fs.readFile(path.join(project.dir, file.path), 'utf8')).toBe(resolved);
  });

  it('refuses an unresolved integration before writing storage', async () => {
    vi.mocked(resolveProjectIntegrations).mockResolvedValue({
      integrations: [],
      enabled: [],
      problems: [{ id: 'missing', reason: 'package missing' }],
    });
    await expect(upgrade()).rejects.toThrow('missing');
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });
  async function addPack() {
    const source = path.join(root, 'source');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'README.md'), 'old pack');
    const pack = {
      integrationId: 'test',
      integrationName: 'Test',
      integrationIcon: null,
      packDir: '@test',
      version: '1.0.0',
      pack: { dir: source },
    };
    vi.mocked(corePackEntries).mockReturnValue([pack]);
    await installFramePacks([pack], project.dir, { report: false });
    await syncPackFiles(project.dir);
    const draft = checkoutDraft(project.dir, lifetime.signal);
    const files = (await readUpgradeFiles(checkoutLayer(draft), lifetime.signal)).filter(
      ({ path }) => path !== 'unpublished.md',
    );
    await withHistory(async ({ history }) => {
      await history.publish(
        new DeploymentPlan({
          base: await history.snapshot(lifetime.signal),
          content: files,
          author: { name: 'operator' },
          message: 'Pack',
          noemataVersion: 'test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest - 1 },
        }),
        lifetime.signal,
      );
    });
    await draft.settle({ published: files, deleted: [], revision: { at: null } }, lifetime.signal);
    await fs.writeFile(path.join(source, 'README.md'), 'new pack');
    return path.join(project.dir, '@frames/@test/README.md');
  }

  it('publishes pack upgrades together with reviewed tracked edits', async () => {
    const packFile = await addPack();
    await fs.writeFile(path.join(project.dir, 'published.md'), 'unpublished edit');
    await upgrade();
    expect(await fs.readFile(packFile, 'utf8')).toBe('new pack');
    await withHistory(async ({ history }) => {
      const { revision } = await history.snapshot(lifetime.signal);
      expect(revision?.migrations).toEqual(ids);
      const entries = await history.read(
        [
          {
            path: 'published.md',
            hash: withHash({ path: 'published.md', contents: { string: 'unpublished edit' } }).hash,
          },
        ],
        lifetime.signal,
      );
      expect(entries).toMatchObject([{ file: { contents: { string: 'unpublished edit' } } }]);
    });
    expect(await fs.readFile(path.join(project.dir, 'published.md'), 'utf8')).toBe(
      'unpublished edit',
    );
  });

  it('refuses a conflicting pack edit before publication', async () => {
    const packFile = await addPack();
    await fs.writeFile(packFile, 'local edit');
    const before = await withHistory(({ history }) => history.headID(lifetime.signal));
    await expect(upgrade()).rejects.toThrow('Workspace validation failed');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(before);
    expect(await fs.readFile(packFile, 'utf8')).toBe('local edit');
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });

  it('rejects file changes after approval before publication', async () => {
    const packFile = await addPack();
    const head = await withHistory(({ history }) => history.headID(lifetime.signal));
    vi.mocked(ensureSessionTable).mockImplementationOnce(async () => {
      await fs.writeFile(packFile, 'concurrent edit');
    });
    await expect(upgrade()).rejects.toThrow('Workspace files changed');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(head);
    expect(await fs.readFile(packFile, 'utf8')).toBe('concurrent edit');
  });

  it('declines without writing files, storage, or completion', async () => {
    const packFile = await addPack();
    const head = await withHistory(({ history }) => history.headID(lifetime.signal));
    confirm.mockResolvedValue(false);
    expect((await upgrade()).applied).toBe(false);
    expect(reviews[0]?.publicationDiff).toContain('+new pack');
    expect(await fs.readFile(packFile, 'utf8')).toBe('old pack');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(head);
    expect(ensureSessionTable).not.toHaveBeenCalled();
    await expect(fs.readFile(path.join(project.dir, '.data/upgrade.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it.each(['unpublished.md', 'new.md', 'noemata.json'])(
    'rejects %s changed during review before DDL',
    async (file) => {
      const head = await withHistory(({ history }) => history.headID(lifetime.signal));
      confirm.mockImplementation(async () => {
        await fs.writeFile(path.join(project.dir, file), 'concurrent edit');
        return true;
      });
      await expect(upgrade()).rejects.toThrow('Workspace files changed');
      expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(head);
      expect(ensureSessionTable).not.toHaveBeenCalled();
    },
  );

  it('publishes local deletions, fetches remote-only files, and excludes local content', async () => {
    await fs.rm(path.join(project.dir, 'published.md'));
    await fs.mkdir(path.join(project.dir, '.local'));
    await fs.writeFile(path.join(project.dir, '.local/draft.md'), 'local only');
    await withHistory(async ({ history }) => {
      const base = await history.snapshot(lifetime.signal);
      await history.publish(
        new DeploymentPlan({
          base,
          content: [
            ...base.content.entries.values(),
            withHash({ path: 'remote.md', contents: { string: 'remote' } }),
          ],
          author: { name: 'other' },
          message: 'Remote file',
          noemataVersion: 'test',
          schema: { schema_version: 5 },
        }),
        lifetime.signal,
      );
    });
    await upgrade();
    const snapshot = await withHistory(({ history }) => history.snapshot(lifetime.signal));
    expect([...snapshot.content.entries.keys()]).toEqual([
      '.settings.json',
      'remote.md',
      'unpublished.md',
    ]);
    expect(await fs.readFile(path.join(project.dir, 'remote.md'), 'utf8')).toBe('remote');
    expect(await fs.readFile(path.join(project.dir, '.local/draft.md'), 'utf8')).toBe('local only');
  });

  it('rejects divergent workspace and deployment edits before approval', async () => {
    await fs.writeFile(path.join(project.dir, 'published.md'), 'local edit');
    await withHistory(async ({ history }) => {
      const base = await history.snapshot(lifetime.signal);
      await history.publish(
        new DeploymentPlan({
          base,
          content: [withHash({ path: 'published.md', contents: { string: 'remote edit' } })],
          author: { name: 'other' },
          message: 'Concurrent edit',
          noemataVersion: 'test',
          schema: { schema_version: 5 },
        }),
        lifetime.signal,
      );
    });
    await expect(upgrade()).rejects.toThrow('Workspace conflicts');
    expect(confirm).not.toHaveBeenCalled();
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });

  it('retries local work after generated config fails without publishing twice', async () => {
    vi.mocked(writeServiceConfigs).mockRejectedValueOnce(new Error('config write failed'));
    await expect(upgrade()).rejects.toThrow('config write failed');
    const before = await withHistory(({ history }) => history.headID(lifetime.signal));
    await expect(fs.readFile(path.join(project.dir, '.data/upgrade.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await upgrade();
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(before);
  });

  it('rejects a head changed during review before DDL', async () => {
    let raced: string | null = null;
    confirm.mockImplementation(async () => {
      await withHistory(async ({ history }) => {
        const base = await history.snapshot(lifetime.signal);
        const plan = new DeploymentPlan({
          base,
          content: [...base.content.entries.values()],
          author: { name: 'other' },
          message: 'Concurrent publication',
          noemataVersion: 'test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
        });
        await history.publish(plan, lifetime.signal);
        raced = plan.revision.id;
      });
      return true;
    });
    await expect(upgrade()).rejects.toThrow('deployment changed');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(raced);
    expect(ensureSessionTable).not.toHaveBeenCalled();
  });

  it('rejects a head changed between validation and publication', async () => {
    let raced: string | null = null;
    vi.mocked(ensureSessionTable).mockImplementationOnce(async () => {
      await withHistory(async ({ history }) => {
        const base = await history.snapshot(lifetime.signal);
        const plan = new DeploymentPlan({
          base,
          content: [...base.content.entries.values()],
          author: { name: 'other' },
          message: 'Concurrent publication',
          noemataVersion: 'test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
        });
        await history.publish(plan, lifetime.signal);
        raced = plan.revision.id;
      });
    });
    await expect(upgrade()).rejects.toThrow('deployment changed');
    expect(await withHistory(({ history }) => history.headID(lifetime.signal))).toBe(raced);
    await expect(fs.readFile(path.join(project.dir, '.data/upgrade.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
