import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { withHash, hashFileContents } from '../../shared/file_system/file_hash.ts';
import { StaleContentError, FileNotFoundError } from '../../shared/file_system/file_errors.ts';
import type { FileOperation } from '../../shared/file_system/file_operation.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import {
  DEPLOYMENT_HEAD_PATH,
  deploymentRevisionPath,
} from '../../shared/deployment/deployment_paths.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import {
  InvalidDeploymentContentError,
  DeploymentHeadExistsError,
  StaleDeploymentError,
  DeploymentNameMismatchError,
  UnsupportedSchemaVersionError,
} from '../../shared/deployment/deployment_errors.ts';
import {
  releaseServing,
  SERVED_SCHEMA_VERSIONS,
} from '../../shared/deployment/deployment_schema_version.ts';
import { ALL_FILES } from '../../shared/file_layer/file_layer.ts';
import { DeploymentLayer } from '../../shared/file_layer/deployment_layer.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const author = { name: 'Jane' };

describe('DeploymentHistory', () => {
  let root: string;
  let files: HostWorkingDirectory;
  let coordinator: LocalCoordinator;
  let history: DeploymentHistory;
  let lifetime: AbortController;
  let signal: AbortSignal;

  beforeEach(async () => {
    lifetime = new AbortController();
    signal = lifetime.signal;
    root = await mkdtemp(join(tmpdir(), 'noemata-deployments-'));
    files = new HostWorkingDirectory({ cwd: join(root, 'workspace') });
    coordinator = new LocalCoordinator({ directory: join(root, 'coordination') });
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({ coordinator, files, areas: DEFAULT_FILE_STORE_AREAS }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal,
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  it('activates after storing the revision, and keeps the head when activation fails', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const failing = vi.fn(async () => {
      throw new Error('Stable views failed');
    });
    await expect(history.publish(plan, signal, failing)).rejects.toThrow('Stable views failed');
    expect(failing).toHaveBeenCalledOnce();
    expect((await history.snapshot(signal)).revision).toBeNull();
    expect(
      (await files.read({ path: deploymentRevisionPath(plan.revision.id) }, signal)).hash,
    ).toBeTruthy();
    const activate = vi.fn(async () => {});
    expect((await history.publish(plan, signal, activate)).id).toBe(plan.revision.id);
    // The head already names the revision, so a repeated call does not activate again.
    await history.publish(plan, signal, activate);
    expect(activate).toHaveBeenCalledOnce();
  });

  it('requires activation for head recovery and repeats activation for resource retries', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'Initial',
      noemataVersion: '1.2.3',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const fail = async () => {
      throw new Error('Installation failed');
    };
    await expect(history.publish(plan, signal, fail)).rejects.toThrow('Installation failed');
    await expect(history.restoreHead(plan.revision.id, signal, fail)).rejects.toThrow(
      'Installation failed',
    );
    expect(await history.headID(signal)).toBeNull();
    const activate = vi.fn(async () => {});
    await history.restoreHead(plan.revision.id, signal, activate);
    await history.restoreHead(plan.revision.id, signal, activate);
    expect(activate).toHaveBeenCalledTimes(2);
    const next = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'two')],
      author,
      message: 'Next',
      noemataVersion: '1.2.3',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(next, signal);
    await expect(history.restoreHead(plan.revision.id, signal, activate)).rejects.toSatisfy(
      DeploymentHeadExistsError.is,
    );
    expect(activate).toHaveBeenCalledTimes(2);
    expect(await history.headID(signal)).toBe(next.revision.id);
  });

  it('plans without writes', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'original')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    expect({
      files: (await files.find({ patterns: ['**/*'] }, signal)).items,
    }).toEqual({ files: [] });
    expect(plan.changes).toEqual([{ path: 'page.json', kind: 'added' }]);
    await history.publish(plan, signal);
    const snapshot = await history.snapshot(signal);
    expect(await history.read([...snapshot.content.entries.values()], signal)).toEqual([
      { file: file('page.json', 'original') },
    ]);
    expect(snapshot.revision?.generation).toBe(0);
  });
  it('activates at most one publisher from the same base, including initial publication', async () => {
    const base = await history.snapshot(signal);
    const plans = ['one', 'two'].map(
      (text) =>
        new DeploymentPlan({
          base,
          content: [file('page.json', text)],
          author,
          message: text,
          noemataVersion: '0.0.0-test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
        }),
    );
    const outcomes = await Promise.allSettled(plans.map((plan) => history.publish(plan, signal)));
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(
      outcomes
        .filter((outcome) => outcome.status === 'rejected')
        .map((outcome) => StaleDeploymentError.is(outcome.reason)),
    ).toEqual([true]);
    expect((await history.snapshot(signal)).revision?.generation).toBe(0);
  });

  it('returns the revision to every concurrent call that publishes the same plan', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const published = await Promise.all([
      history.publish(plan, signal),
      history.publish(plan, signal),
    ]);
    expect(published.map(({ id }) => id)).toEqual([plan.revision.id, plan.revision.id]);
    expect((await history.snapshot(signal)).revision?.generation).toBe(0);
  });

  it('keeps the head as a coordinator value and the revision files in the working directory', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, signal);
    const release = releaseServing(SERVED_SCHEMA_VERSIONS.newest);
    expect(Object.fromEntries(await coordinator.listValues('', null))).toEqual({
      [DEPLOYMENT_HEAD_PATH]: JSON.stringify({
        id: plan.revision.id,
        schema_version: SERVED_SCHEMA_VERSIONS.newest,
        ...(release === null ? {} : { required_noemata_version: release }),
        deployment_name: 'noemata',
      }),
    });
    expect(
      (await files.find({ patterns: ['.shared/**'] }, signal)).items.map(({ entry }) => entry.path),
    ).toEqual([deploymentRevisionPath(plan.revision.id)]);
    const stale = new DeploymentPlan({
      base: { ...(await history.snapshot(signal)), token: 'superseded' },
      content: [file('page.json', 'two')],
      author,
      message: 'Stale',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await expect(history.publish(stale, signal)).rejects.toSatisfy(StaleDeploymentError.is);
  });

  it('records the schema version and noemata version at generation zero and reuses stored contents', async () => {
    const page = file('page.json', 'one');
    const first = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [page],
      author,
      message: 'First',
      noemataVersion: '1.2.3',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(first, signal);
    const base = await history.snapshot(signal);
    expect(base.revision).toMatchObject({
      schema_version: SERVED_SCHEMA_VERSIONS.newest,
      noemata_version: '1.2.3',
      generation: 0,
      parent: null,
    });
    const retained = new DeploymentPlan({
      base,
      content: [{ path: page.path, hash: page.hash }, file('other.json', 'two')],
      author,
      message: 'Retain',
      noemataVersion: '1.2.3',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    expect(retained.changed().map((changed) => changed.path)).toEqual(['other.json']);
    expect(retained.changes).toEqual([{ path: 'other.json', kind: 'added' }]);
    await history.publish(retained, signal);
    const snapshot = await history.snapshot(signal);
    expect(await history.read([...snapshot.content.entries.values()], signal)).toEqual([
      { file: file('other.json', 'two') },
      { file: page },
    ]);
  });

  it.each([
    {
      name: 'a newer schema version that a release serves',
      revision: {
        schema_version: SERVED_SCHEMA_VERSIONS.newest + 1,
        required_noemata_version: '9.1.0',
      },
      message: (id: string) =>
        `Revision ${id} requires noemata 9.1.0 or later; upgrade this instance.`,
    },
    {
      name: 'a newer schema version that no release serves',
      revision: {
        schema_version: SERVED_SCHEMA_VERSIONS.newest + 1,
        required_noemata_version: undefined,
      },
      message: (id: string) =>
        `Revision ${id} requires schema version ${SERVED_SCHEMA_VERSIONS.newest + 1}, and this build of noemata serves versions ${SERVED_SCHEMA_VERSIONS.oldest} to ${SERVED_SCHEMA_VERSIONS.newest}; upgrade this instance to a newer build. No release serves that version yet.`,
    },
    {
      name: 'a schema version older than the oldest served version',
      revision: { schema_version: SERVED_SCHEMA_VERSIONS.oldest - 1 },
      message: (id: string) =>
        `Revision ${id} uses schema version ${SERVED_SCHEMA_VERSIONS.oldest - 1}, and this build of noemata serves versions ${SERVED_SCHEMA_VERSIONS.oldest} to ${SERVED_SCHEMA_VERSIONS.newest}. Upgrade the deployment with this build: \`noemata upgrade\`.`,
    },
  ])('refuses a revision at $name', async ({ revision, message: messageOf }) => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    // Another build records its own schema version: the revision file and the head hold it.
    vi.spyOn(plan, 'revision', 'get').mockReturnValue({ ...plan.revision, ...revision });
    await history.publish(plan, signal);
    const fresh = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({ coordinator, files, areas: DEFAULT_FILE_STORE_AREAS }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal,
    });
    const message = messageOf(plan.revision.id);
    const unsupported = (error: unknown) =>
      UnsupportedSchemaVersionError.is(error) && error.message === message;
    await expect(fresh.snapshot(signal)).rejects.toSatisfy(unsupported);
    // The serving layer reads the schema version from the head and rejects a revision this build does not serve.
    const layer = new DeploymentLayer({ history: fresh, revision: 'latest' });
    await expect(layer.list(ALL_FILES, null, signal)).rejects.toSatisfy(unsupported);
  });

  it('records the deployment name and rejects a revision read under a different name', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'one')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const published = await history.publish(plan, signal);
    const other = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata_wt_task',
      layers: createAreaLayers({ coordinator, files, areas: DEFAULT_FILE_STORE_AREAS }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal,
    });
    expect(published.deployment_name).toBe('noemata');
    await expect(other.snapshot(signal)).rejects.toSatisfy(
      (error: unknown) =>
        DeploymentNameMismatchError.is(error) &&
        error.recorded === 'noemata' &&
        error.configured === 'noemata_wt_task',
    );
  });

  it('orders revisions by generation under clock skew and retains deleted content', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(2000000000000);
    const first = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'first')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(first, signal);
    const old = await history.snapshot(signal);
    now.mockReturnValue(1000000000000);
    const second = new DeploymentPlan({
      base: old,
      content: [],
      author,
      message: 'Delete',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(second, signal);
    expect(second.revision).toMatchObject({ generation: 1, parent: first.revision.id });
    expect(second.changes).toEqual([{ path: 'page.json', kind: 'deleted' }]);
    expect([...(await history.snapshot(signal)).content.entries]).toEqual([]);
    expect(await history.read([...old.content.entries.values()], signal)).toEqual([
      { file: file('page.json', 'first') },
    ]);
  });

  it('leaves head unchanged on preparation failure and retries ambiguous activation', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'content')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const bulk = files.bulk.bind(files);
    const writesTo = (ops: FileOperation[], path: string) =>
      ops.some((op) => 'write' in op && op.write.path === path);
    const unavailable = vi.spyOn(files, 'bulk').mockImplementation(async (ops, throwOnError) => {
      if (writesTo(ops, deploymentRevisionPath(plan.revision.id))) {
        throw new Error('unavailable');
      }
      return bulk(ops, throwOnError, signal);
    });
    await expect(history.publish(plan, signal)).rejects.toThrow('unavailable');
    expect((await history.snapshot(signal)).revision).toBeNull();
    unavailable.mockRestore();
    const swap = coordinator.compareAndSwap.bind(coordinator);
    vi.spyOn(coordinator, 'compareAndSwap').mockImplementation(async (writes, signal) => {
      await swap(writes, signal);
      throw new Error('reply lost');
    });
    await expect(history.publish(plan, signal)).rejects.toThrow('reply lost');
    expect(await history.publish(plan, signal)).toEqual(plan.revision);
    expect((await history.snapshot(signal)).revision?.generation).toBe(0);
  });

  it('does not mistake an in-flight create claim for a persisted revision', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [file('page.json', 'content')],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const bulk = files.bulk.bind(files);
    vi.spyOn(files, 'bulk').mockImplementation(async (ops, throwOnError) =>
      ops.some((op) => 'write' in op)
        ? ops.flatMap((op) =>
            'write' in op
              ? [
                  {
                    error: new StaleContentError(
                      op.write.path,
                      null,
                      hashFileContents(op.write.contents),
                    ),
                  },
                ]
              : [],
          )
        : bulk(ops, throwOnError, signal),
    );
    await expect(history.publish(plan, signal)).rejects.toThrow(FileNotFoundError);
    expect((await history.snapshot(signal)).revision).toBeNull();
  });

  it('does not activate a publication after cancellation', async () => {
    const plan = new DeploymentPlan({
      base: await history.snapshot(signal),
      content: [],
      author,
      message: 'First',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    const cancelled = new AbortController();
    const bulk = files.bulk.bind(files);
    vi.spyOn(files, 'bulk').mockImplementation(async (ops, throwOnError) => {
      const result = await bulk(ops, throwOnError, signal);
      if (ops.some((op) => 'write' in op)) {
        cancelled.abort();
      }
      return result;
    });
    await expect(history.publish(plan, cancelled.signal)).rejects.toThrow();
    expect((await history.snapshot(signal)).revision).toBeNull();
  });

  it.each([
    '.local/preferences.json',
    '@frames/.local/ben/check.json',
    '.shared/journal.json',
    '.data/state.json',
    '.env',
    '@frames/.env.production',
  ])('rejects private or operational file %s in shared content', async (path) => {
    const base = await history.snapshot(signal);
    expect(
      () =>
        new DeploymentPlan({
          base,
          content: [file(path, '{}')],
          author,
          message: '',
          noemataVersion: '0.0.0-test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
        }),
    ).toThrow(InvalidDeploymentContentError);
  });
});
