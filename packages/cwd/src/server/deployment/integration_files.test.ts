import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import { SERVED_SCHEMA_VERSIONS } from '../../shared/deployment/deployment_schema_version.ts';
import { applyDraftUpdate, planDraftUpdate } from '../../shared/deployment/draft_update.ts';
import { planPublication } from '../../shared/deployment/publication.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import type { FileEntry } from '../../shared/file_system/file.ts';
import { DiskLayer } from '../file_layer/disk_layer.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const hashOf = (string: string) => file('', string).hash;

const PACK = '@frames/@acme';
const MANIFEST = `${PACK}/.pack.json`;
const LISTED = `${PACK}/listed.frame.json`;
const GONE = `${PACK}/gone.frame.json`;
const EDITED = `${PACK}/edited.frame.json`;
const MINE = `${PACK}/mine.frame.json`;

/** Returns a manifest listing each file by pack-relative path and text hash. */
function manifest(version: string, files: Record<string, string>): string {
  return JSON.stringify({
    integrationId: 'acme',
    version,
    files: Object.entries(files).map(([path, text]) => ({ path, sha256: hashOf(text) })),
  });
}

describe('integration files of a draft', () => {
  let root: string;
  let checkout: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  let disk: DiskLayer;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-integration-files-'));
    checkout = join(root, 'checkout');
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
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  async function put(files: Record<string, string>): Promise<void> {
    await Promise.all(
      Object.entries(files).map(async ([path, text]) => {
        await mkdir(dirname(join(checkout, path)), { recursive: true });
        await writeFile(join(checkout, path), text);
      }),
    );
  }

  /**
   * Publishes a revision of the served files with each given file replaced, or
   * deleted when its text is `null`.
   */
  async function publish(files: Record<string, string | null>): Promise<DeploymentPlan> {
    const base = await history.snapshot(lifetime.signal);
    const content = new Map<string, FileEntry>(
      [...base.content.entries.values()].map(({ path, hash }) => [path, { path, hash }]),
    );
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        content.delete(path);
      } else {
        content.set(path, file(path, text));
      }
    }
    const plan = new DeploymentPlan({
      base,
      content: [...content.values()],
      author: { name: 'other', username: 'other' },
      message: 'Elsewhere',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, lifetime.signal);
    return plan;
  }

  /**
   * Publishes `files` and records the published entries as the draft's base,
   * with the published revision as the tracked revision.
   */
  async function settled(files: Record<string, string>): Promise<void> {
    await put(files);
    const plan = await publish(files);
    await disk.settle(
      { published: [...plan.tree()], deleted: [], revision: { at: plan.revision.id } },
      lifetime.signal,
    );
  }

  function planned() {
    return planPublication({
      draft: disk,
      history,
      conflicts: 'theirs',
      author: { name: 'op', username: 'op' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      rewrite: null,
      schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
      contents: null,
      signal: lifetime.signal,
    });
  }

  async function classified() {
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    return {
      kept: plan.kept.map(({ path }) => path).sort(),
      conflicts: plan.conflicts.map(({ path, kind }) => [path, kind]).sort(),
    };
  }

  it('publishes unedited listed files with an unknown base and classifies other pack files normally', async () => {
    await publish({
      [MANIFEST]: manifest('1', {
        'listed.frame.json': 'listed 1',
        'edited.frame.json': 'edited 1',
      }),
      [LISTED]: 'listed 1',
      [EDITED]: 'edited 1',
      [MINE]: 'mine there',
    });
    await put({
      [MANIFEST]: manifest('2', {
        'listed.frame.json': 'listed 2',
        'edited.frame.json': 'edited 2',
      }),
      [LISTED]: 'listed 2',
      [EDITED]: 'edited here',
      [MINE]: 'mine here',
    });
    expect(await classified()).toEqual({
      kept: [MANIFEST, LISTED],
      conflicts: [
        [EDITED, 'first-run-divergent'],
        [MINE, 'first-run-divergent'],
      ],
    });
  });

  it('publishes unedited listed files when both draft and deployment changed since the base', async () => {
    await settled({
      [MANIFEST]: manifest('1', { 'listed.frame.json': 'listed 1' }),
      [LISTED]: 'listed 1',
      [MINE]: 'mine 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'listed.frame.json': 'listed 2' }),
      [LISTED]: 'listed 2',
      [MINE]: 'mine there',
    });
    await put({
      [MANIFEST]: manifest('3', { 'listed.frame.json': 'listed 3' }),
      [LISTED]: 'listed 3',
      [MINE]: 'mine here',
    });
    expect(await classified()).toEqual({
      kept: [MANIFEST, LISTED],
      conflicts: [[MINE, 'both-edited']],
    });
  });

  it('publishes a deletion when the served manifest lists the file and the draft manifest drops it', async () => {
    await settled({
      [MANIFEST]: manifest('1', { 'listed.frame.json': 'listed 1', 'gone.frame.json': 'gone 1' }),
      [LISTED]: 'listed 1',
      [GONE]: 'gone 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'listed.frame.json': 'listed 1', 'gone.frame.json': 'gone 2' }),
      [GONE]: 'gone 2',
    });
    await put({ [MANIFEST]: manifest('3', { 'listed.frame.json': 'listed 1' }) });
    await unlink(join(checkout, GONE));
    expect(await classified()).toEqual({ kept: [MANIFEST, GONE], conflicts: [] });
  });

  it('plans a publication with the draft version of the integration', async () => {
    await publish({
      [MANIFEST]: manifest('1', { 'listed.frame.json': 'listed 1' }),
      [LISTED]: 'listed 1',
    });
    await put({
      [MANIFEST]: manifest('2', { 'listed.frame.json': 'listed 2' }),
      [LISTED]: 'listed 2',
    });
    const { conflicts, plan } = await planned();
    expect({
      conflicts,
      tree: Object.fromEntries(plan.tree().map((entry) => [entry.path, entry.hash])),
    }).toEqual({
      conflicts: [],
      tree: {
        [MANIFEST]: hashOf(manifest('2', { 'listed.frame.json': 'listed 2' })),
        [LISTED]: hashOf('listed 2'),
      },
    });
  });

  it('publishes each unedited listed file with the draft manifest, including deployment changes', async () => {
    const A = `${PACK}/a.frame.json`;
    const B = `${PACK}/b.frame.json`;
    await settled({
      [MANIFEST]: manifest('1', { 'a.frame.json': 'a 1', 'b.frame.json': 'b 1' }),
      [A]: 'a 1',
      [B]: 'b 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'a.frame.json': 'a 2', 'b.frame.json': 'b 1' }),
      [A]: 'a 2',
    });
    const local = manifest('3', { 'a.frame.json': 'a 1', 'b.frame.json': 'b 3' });
    await put({ [MANIFEST]: local, [B]: 'b 3' });
    expect(await classified()).toEqual({ kept: [MANIFEST, A, B], conflicts: [] });
    const { plan } = await planned();
    expect(Object.fromEntries(plan.tree().map((entry) => [entry.path, entry.hash]))).toEqual({
      [MANIFEST]: hashOf(local),
      [A]: hashOf('a 1'),
      [B]: hashOf('b 3'),
    });
  });

  it('records no tracked revision when an update keeps an unchanged pack file at an older base', async () => {
    const A = `${PACK}/a.frame.json`;
    const B = `${PACK}/b.frame.json`;
    await settled({
      [MANIFEST]: manifest('1', { 'a.frame.json': 'a 1', 'b.frame.json': 'b 1' }),
      [A]: 'a 1',
      [B]: 'b 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'a.frame.json': 'a 2', 'b.frame.json': 'b 1' }),
      [A]: 'a 2',
    });
    await put({
      [MANIFEST]: manifest('3', { 'a.frame.json': 'a 1', 'b.frame.json': 'b 3' }),
      [B]: 'b 3',
    });
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    await applyDraftUpdate({
      plan,
      draft: disk,
      history,
      conflicts: 'keep',
      signal: lifetime.signal,
    });
    const listing = await disk.list({ patterns: ['**'], exclude: [] }, null, lifetime.signal);
    if (listing === 'unchanged') {
      throw new Error('A listing without a known token is never unchanged');
    }
    expect({
      revision: await disk.revision(lifetime.signal),
      a: listing.tree.entries.get(A),
    }).toEqual({ revision: null, a: { path: A, hash: hashOf('a 1') } });
  });

  it('keeps each published-manifest file when the draft keeps its base manifest', async () => {
    const A = `${PACK}/a.frame.json`;
    await settled({
      [MANIFEST]: manifest('1', { 'a.frame.json': 'a 1' }),
      [A]: 'a 1',
    });
    await publish({ [MANIFEST]: manifest('2', { 'a.frame.json': 'a 2' }), [A]: 'a 2' });
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    expect(plan.take.map(({ path }) => path).sort()).toEqual([MANIFEST, A]);
  });

  it('removes a published-only file when the draft publishes a manifest without it', async () => {
    const ADDED = `${PACK}/added.frame.json`;
    await settled({
      [MANIFEST]: manifest('1', { 'listed.frame.json': 'listed 1' }),
      [LISTED]: 'listed 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'listed.frame.json': 'listed 1', 'added.frame.json': 'added 2' }),
      [ADDED]: 'added 2',
    });
    await put({
      [MANIFEST]: manifest('3', { 'listed.frame.json': 'listed 3' }),
      [LISTED]: 'listed 3',
    });
    const update = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    const planned = await planPublication({
      draft: disk,
      history,
      conflicts: 'theirs',
      author: { name: 'op', username: 'op' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      rewrite: null,
      schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
      contents: null,
      signal: lifetime.signal,
    });
    expect({
      taken: update.take.map(({ path }) => path),
      kept: update.kept.map(({ path }) => path).sort(),
      tree: planned.plan
        .tree()
        .map(({ path }) => path)
        .sort(),
    }).toEqual({
      taken: [],
      kept: [MANIFEST, ADDED, LISTED],
      tree: [MANIFEST, LISTED],
    });
  });

  it('takes a published-only file when the draft keeps the published manifest', async () => {
    const ADDED = `${PACK}/added.frame.json`;
    await settled({
      [MANIFEST]: manifest('1', { 'listed.frame.json': 'listed 1' }),
      [LISTED]: 'listed 1',
    });
    await publish({
      [MANIFEST]: manifest('2', { 'listed.frame.json': 'listed 1', 'added.frame.json': 'added 2' }),
      [ADDED]: 'added 2',
    });
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    expect({
      taken: plan.take.map(({ path }) => path).sort(),
      kept: plan.kept.map(({ path }) => path),
    }).toEqual({ taken: [MANIFEST, ADDED], kept: [] });
  });
});
