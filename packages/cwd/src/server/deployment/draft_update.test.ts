import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import {
  applyDraftUpdate,
  planDraftUpdate,
  resolveDraftPaths,
} from '../../shared/deployment/draft_update.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import { isTombstone } from '../../shared/file_layer/tree.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import type { FileEntry } from '../../shared/file_system/file.ts';
import { DiskLayer } from '../file_layer/disk_layer.ts';
import { TrackedPaths } from '../file_layer/tracked_paths.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { SERVED_SCHEMA_VERSIONS } from '../../shared/deployment/deployment_schema_version.ts';
import { DEPLOYMENT_SETTINGS_PATH } from '../../shared/deployment/deployment_settings.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const hashOf = (string: string) => file('', string).hash;

const KEPT = '@frames/kept.frame.json';
const EDITED = '@frames/edited.frame.json';
const DROPPED = '@frames/dropped.frame.json';
const ADDED = '@frames/added.frame.json';

describe('updating a disk draft', () => {
  let root: string;
  let checkout: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  let disk: DiskLayer;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-draft-update-'));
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
    await Promise.all([
      put(KEPT, '{"kept":1}'),
      put(EDITED, '{"edited":1}'),
      put(DROPPED, '{"dropped":1}'),
    ]);
    const initial = await publish({
      [KEPT]: '{"kept":1}',
      [EDITED]: '{"edited":1}',
      [DROPPED]: '{"dropped":1}',
    });
    await disk.settle(
      { published: initial, deleted: [], revision: { at: await history.headID(lifetime.signal) } },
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

  async function onDisk(): Promise<Record<string, string>> {
    const tree = await disk.listAll({ patterns: ['**'], exclude: [] }, lifetime.signal);
    const paths = [...tree.entries.keys()];
    return Object.fromEntries(
      await Promise.all(
        paths.sort().map(async (path) => [path, await readFile(join(checkout, path), 'utf8')]),
      ),
    );
  }

  /**
   * Publishes a revision of the served files with each given file replaced, or
   * deleted when its text is `null`.
   */
  async function publish(files: Record<string, string | null>): Promise<FileEntry[]> {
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
    return [...plan.tree()];
  }

  /** The hash that the disk lists for `path`, or `null` when it does not list the path. */
  async function listed(path: string): Promise<string | null> {
    const listing = await disk.list({ patterns: ['**'], exclude: [] }, null, lifetime.signal);
    if (listing === 'unchanged') {
      throw new Error('A listing without a known token is never unchanged');
    }
    const entry = listing.tree.entries.get(path);
    return entry === undefined || isTombstone(entry) ? null : entry.hash;
  }

  async function update(conflicts: 'keep' | 'ours' | 'theirs' = 'keep') {
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    return applyDraftUpdate({ plan, draft: disk, history, conflicts, signal: lifetime.signal });
  }

  it("takes the revision's version of every file the disk has not changed since its base", async () => {
    await put(EDITED, '{"edited":"here"}');
    await publish({ [KEPT]: '{"kept":2}', [DROPPED]: null, [ADDED]: '{"added":1}' });

    const report = await update();
    expect({
      taken: report.taken.map(({ path, revision }) => [path, revision !== null]).sort(),
      kept: report.kept.map(({ path }) => path),
      conflicts: report.conflicts,
    }).toEqual({
      taken: [
        [ADDED, true],
        [DROPPED, false],
        [KEPT, true],
      ],
      kept: [EDITED],
      conflicts: [],
    });
    expect(await onDisk()).toEqual({
      [ADDED]: '{"added":1}',
      [EDITED]: '{"edited":"here"}',
      [KEPT]: '{"kept":2}',
    });
    expect(Object.fromEntries((await new TrackedPaths(checkout).read()).paths)).toEqual({
      [ADDED]: hashOf('{"added":1}'),
      [EDITED]: hashOf('{"edited":1}'),
      [KEPT]: hashOf('{"kept":2}'),
    });
    // A second update takes nothing.
    expect((await update()).taken).toEqual([]);
  });

  it("takes the revision's settings file, which no write through a working directory reaches", async () => {
    const settings = '{"db":{"clickhouse":{"cluster":"default"}},"integrations":{}}\n';
    await publish({ [DEPLOYMENT_SETTINGS_PATH]: settings });

    const report = await update();
    expect({
      taken: report.taken.map(({ path }) => path),
      onDisk: (await onDisk())[DEPLOYMENT_SETTINGS_PATH],
      tracked: (await new TrackedPaths(checkout).read()).paths.get(DEPLOYMENT_SETTINGS_PATH),
    }).toEqual({
      taken: [DEPLOYMENT_SETTINGS_PATH],
      onDisk: settings,
      tracked: hashOf(settings),
    });
  });

  it("keeps conflicts by default and takes the revision's versions with `theirs`", async () => {
    await Promise.all([put(EDITED, '{"edited":"here"}'), unlink(join(checkout, KEPT))]);
    await publish({ [EDITED]: '{"edited":"there"}', [KEPT]: '{"kept":"there"}' });

    const kept = await update();
    expect(kept.conflicts.map(({ path, kind }) => [path, kind]).sort()).toEqual([
      [EDITED, 'both-edited'],
      [KEPT, 'deleted-locally-edited-remotely'],
    ]);
    expect((await onDisk())[EDITED]).toBe('{"edited":"here"}');

    const taken = await update('theirs');
    expect(taken.conflicts).toEqual([]);
    expect(await onDisk()).toMatchObject({
      [EDITED]: '{"edited":"there"}',
      [KEPT]: '{"kept":"there"}',
    });
  });

  it('keeps the local version of a conflict with ours as a change to publish', async () => {
    await put(EDITED, '{"edited":"here"}');
    await publish({ [EDITED]: '{"edited":"there"}' });

    const report = await update('ours');
    expect({ conflicts: report.conflicts, taken: report.taken }).toEqual({
      conflicts: [],
      taken: [],
    });
    expect((await onDisk())[EDITED]).toBe('{"edited":"here"}');
    expect((await new TrackedPaths(checkout).read()).paths.get(EDITED)).toBe(
      hashOf('{"edited":"there"}'),
    );
    expect((await planDraftUpdate({ draft: disk, history, signal: lifetime.signal })).kept).toEqual(
      [
        {
          path: EDITED,
          draft: hashOf('{"edited":"here"}'),
          revision: hashOf('{"edited":"there"}'),
        },
      ],
    );
  });

  it('takes `theirs` only when the expected hash matches', async () => {
    await Promise.all([put(EDITED, '{"edited":"here"}'), put(KEPT, '{"kept":"here"}')]);
    const { results } = await resolveDraftPaths({
      draft: disk,
      history,
      paths: [
        { path: EDITED, take: 'theirs', expected: hashOf('{"edited":"here"}') },
        { path: KEPT, take: 'theirs', expected: hashOf('{"kept":"seen earlier"}') },
      ],
      signal: lifetime.signal,
    });
    expect(results.map((result) => ('error' in result ? result.error.name : 'success'))).toEqual([
      'success',
      'StaleContentError',
    ]);
    expect(await onDisk()).toMatchObject({
      [EDITED]: '{"edited":1}',
      [KEPT]: '{"kept":"here"}',
    });
  });

  it('records the revision as the base of a file that matches the revision and has no known base', async () => {
    await publish({ [ADDED]: '{"added":1}' });
    await put(ADDED, '{"added":1}');
    const report = await update();
    expect(report.taken.map(({ path }) => path)).toEqual([]);
    expect((await new TrackedPaths(checkout).read()).paths.get(ADDED)).toBe(hashOf('{"added":1}'));
  });

  it('records the revision the update brought the checkout to', async () => {
    await publish({ [EDITED]: '{"edited":"elsewhere"}', [ADDED]: '{"added":1}' });
    const before = await disk.revision(lifetime.signal);
    await update();
    const head = await history.headID(lifetime.signal);
    expect({ before, after: await disk.revision(lifetime.signal) }).toEqual({
      before: expect.not.stringMatching(head!),
      after: head,
    });
  });

  it('records no tracked revision while a conflict keeps an older base, and lists the file', async () => {
    await publish({ [EDITED]: '{"edited":"elsewhere"}' });
    await put(EDITED, '{"edited":"here"}');
    const report = await update();
    expect(report.conflicts.map(({ path }) => path)).toEqual([EDITED]);
    // The disk returns to the base, which the latest revision no longer has.
    await put(EDITED, '{"edited":1}');
    expect({
      revision: await disk.revision(lifetime.signal),
      listed: await listed(EDITED),
    }).toEqual({ revision: null, listed: hashOf('{"edited":1}') });
  });

  it('records no tracked revision after `ours` against a later revision, and lists the file', async () => {
    await publish({ [EDITED]: '{"edited":"elsewhere"}' });
    await put(EDITED, '{"edited":"here"}');
    await resolveDraftPaths({
      draft: disk,
      history,
      paths: [{ path: EDITED, take: 'ours', expected: hashOf('{"edited":"here"}') }],
      signal: lifetime.signal,
    });
    // The disk matches the new base, which the tracked revision does not have.
    await put(EDITED, '{"edited":"elsewhere"}');
    expect({
      revision: await disk.revision(lifetime.signal),
      listed: await listed(EDITED),
    }).toEqual({ revision: null, listed: hashOf('{"edited":"elsewhere"}') });
  });

  it('lists the local files separately from the changes to publish', async () => {
    await Promise.all([
      put(EDITED, '{"edited":"here"}'),
      put('@frames/.local/edited.frame.json', '{"mine":true}'),
      put('@frames/scratch.local/notes.md', '# Notes'),
    ]);
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    expect({ kept: plan.kept.map(({ path }) => path), local: plan.local }).toEqual({
      kept: [EDITED],
      local: ['@frames/.local/edited.frame.json', '@frames/scratch.local/notes.md'],
    });
  });

  it('keeps a file the disk changed after the plan read it', async () => {
    await publish({ [KEPT]: '{"kept":2}' });
    const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
    await put(KEPT, '{"kept":"meanwhile"}');
    const report = await applyDraftUpdate({
      plan,
      draft: disk,
      history,
      conflicts: 'keep',
      signal: lifetime.signal,
    });
    expect({ skipped: report.skipped, taken: report.taken }).toEqual({
      skipped: [KEPT],
      taken: [],
    });
    expect((await onDisk())[KEPT]).toBe('{"kept":"meanwhile"}');
    expect((await new TrackedPaths(checkout).read()).paths.get(KEPT)).toBe(hashOf('{"kept":1}'));
  });
});
