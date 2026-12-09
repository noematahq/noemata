import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { RequiredVersionBumpRefusedError } from '../../shared/deployment/deployment_errors.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import { publishDraft } from '../../shared/deployment/publication.ts';
import {
  releaseServing,
  SERVED_SCHEMA_VERSIONS,
} from '../../shared/deployment/deployment_schema_version.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { DiskLayer } from '../file_layer/disk_layer.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

const PAGE = '@frames/a.page.json';

/** The schema version and its first release, as a bump reports them. */
function releaseOf(schemaVersion: number): {
  schemaVersion: number;
  noemataVersion: string | null;
} {
  return { schemaVersion, noemataVersion: releaseServing(schemaVersion) };
}

/** The name a refusal gives the first release that serves `schemaVersion`. */
function releaseName(schemaVersion: number): string {
  const release = releaseServing(schemaVersion);
  return release === null
    ? `an unreleased build (schema version ${schemaVersion})`
    : `noemata ${release}`;
}

describe('publishing over a revision at a lower schema version', () => {
  let root: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  let disk: DiskLayer;
  const own = { ...SERVED_SCHEMA_VERSIONS };
  const older = own.newest;
  const newer = own.newest + 1;

  beforeEach(async () => {
    // This build publishes one schema version above the served revision and still serves that revision.
    Object.assign(SERVED_SCHEMA_VERSIONS, { newest: newer, oldest: older });
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-publication-schema-version-'));
    const checkout = join(root, 'checkout');
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({
        coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
        files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
        areas: DEFAULT_FILE_STORE_AREAS,
      }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal: lifetime.signal,
    });
    disk = new DiskLayer({
      cwd: checkout,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    // An older build published the served revision.
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: [withHash({ path: PAGE, contents: { string: '{"a":1}' } })],
      author: { name: 'other' },
      message: 'Older build',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: older, schema_hash: 'served' },
    });
    await history.publish(plan, lifetime.signal);
    await disk.settle(
      { published: [...plan.tree()], deleted: [], revision: { at: plan.revision.id } },
      lifetime.signal,
    );
    await mkdir(dirname(join(checkout, PAGE)), { recursive: true });
    await writeFile(join(checkout, PAGE), '{"a":2}');
  });
  afterEach(async () => {
    Object.assign(SERVED_SCHEMA_VERSIONS, own);
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  const publish = (options: {
    bumpRequiredVersion: boolean;
    dryRun: boolean;
    schemaVersion: number;
    /** The hash this build holds for `schemaVersion`. The served revision records `served`. */
    schemaHash?: string;
    migrations?: readonly string[];
    refreshSchema?: boolean;
  }) =>
    publishDraft({
      migrations: options.migrations,
      refreshSchema: options.refreshSchema,
      draft: disk,
      history,
      author: { name: 'op', username: 'op' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      validate: null,
      install: null,
      contents: null,
      signal: lifetime.signal,
      bumpRequiredVersion: options.bumpRequiredVersion,
      dryRun: options.dryRun,
      rewrite: null,
      schema: async () => ({
        schema_version: options.schemaVersion,
        schema_hash: options.schemaHash ?? 'served',
      }),
    });
  const servedVersion = async () =>
    (await history.snapshot(lifetime.signal)).revision?.schema_version;

  it('keeps the served schema version when the chosen version does not exceed it', async () => {
    const published = await publish({
      bumpRequiredVersion: false,
      dryRun: false,
      schemaVersion: older,
    });
    expect('published' in published && published.published).toMatchObject({
      bump: null,
      revision: { schema_version: older },
    });
    expect(await servedVersion()).toBe(older);
  });

  it('refuses a bump unless the caller allows it, in a dry run too', async () => {
    const refusal = await publish({
      bumpRequiredVersion: false,
      dryRun: false,
      schemaVersion: newer,
    }).catch((error: unknown) => error);
    expect(RequiredVersionBumpRefusedError.is(refusal) && refusal).toMatchObject({
      bump: {
        raised: {
          from: releaseOf(older),
          to: releaseOf(newer),
        },
      },
      message: `This publication raises the deployment's required Noemata version from ${releaseName(older)} to ${releaseName(newer)}. Instances on an older version stop serving the deployment and stop scheduling workflows until they are upgraded. Nothing was published.`,
    });
    expect(await servedVersion()).toBe(older);

    await expect(
      publish({ bumpRequiredVersion: false, dryRun: true, schemaVersion: newer }),
    ).rejects.toSatisfy(RequiredVersionBumpRefusedError.is);
    const planned = await publish({
      bumpRequiredVersion: true,
      dryRun: true,
      schemaVersion: newer,
    });
    expect(Object.keys(planned)).toEqual(['planned']);

    const published = await publish({
      bumpRequiredVersion: true,
      dryRun: false,
      schemaVersion: newer,
    });
    expect('published' in published && published.published.revision).toMatchObject({
      schema_version: newer,
    });
    expect(await servedVersion()).toBe(newer);
  });

  it('refuses other schemas for the served schema version unless the caller allows them', async () => {
    const bump = { schemas: { version: releaseOf(older) } };
    const servedSchemaHash = async () =>
      (await history.snapshot(lifetime.signal)).revision?.schema_hash;
    const other = { dryRun: false, schemaVersion: older, schemaHash: 'other' };

    const refusal = await publish({ ...other, bumpRequiredVersion: false }).catch(
      (error: unknown) => error,
    );
    expect(RequiredVersionBumpRefusedError.is(refusal) && refusal).toMatchObject({
      bump,
      message: `This publication records other schemas for schema version ${older} than the build that published the served revision. Instances on that build may reject files that this publication accepts, until they are upgraded to this build. Nothing was published.`,
    });
    expect(await servedSchemaHash()).toBe('served');

    const published = await publish({ ...other, bumpRequiredVersion: true });
    expect('published' in published && published.published).toMatchObject({
      bump,
      revision: { schema_version: older, schema_hash: 'other' },
    });
    expect(await servedSchemaHash()).toBe('other');
  });
  it('publishes migration completion without file changes and inherits it on ordinary publication', async () => {
    const options = { bumpRequiredVersion: true, dryRun: false, schemaVersion: older };
    await publish(options);
    const before = await history.headID(lifetime.signal);
    const dry = await publish({ ...options, migrations: ['first'], dryRun: true });
    expect('planned' in dry && dry.planned.changes).toEqual([]);
    expect(await history.headID(lifetime.signal)).toBe(before);
    const upgraded = await publish({ ...options, migrations: ['first'] });
    expect('published' in upgraded && upgraded.published.revision.migrations).toEqual(['first']);
    expect(Object.keys(await publish({ ...options, migrations: ['first'] }))).toEqual([
      'unchanged',
    ]);
    await writeFile(join(root, 'checkout', PAGE), '{"a":3}');
    const ordinary = await publish(options);
    expect('published' in ordinary && ordinary.published.revision.migrations).toEqual(['first']);
  });

  it('refreshes schema provenance without file changes when requested', async () => {
    const options = { bumpRequiredVersion: true, dryRun: false, schemaVersion: older };
    await publish(options);
    const refreshed = await publish({ ...options, schemaHash: 'new-hash', refreshSchema: true });
    expect('published' in refreshed && refreshed.published.revision.schema_hash).toBe('new-hash');
  });
});
