import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import { StaleDeploymentError } from '../../shared/deployment/deployment_errors.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import {
  planPublication,
  publishDraft,
  type PublishDraftResult,
} from '../../shared/deployment/publication.ts';
import {
  applyDraftUpdate,
  planDraftUpdate,
  resolveDraftPaths,
} from '../../shared/deployment/draft_update.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import {
  ALL_FILES,
  PUBLISHED_FILES,
  type DraftBases,
  type DraftFileLayer,
  type FileScope,
} from '../../shared/file_layer/file_layer.ts';
import { MemoryLayer } from '../../shared/file_layer/memory_layer.ts';
import { textContents } from '../../shared/file_system/file_contents.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import type { File, FileEntry } from '../../shared/file_system/file.ts';
import { DiskLayer } from '../file_layer/disk_layer.ts';
import { TrackedPaths } from '../file_layer/tracked_paths.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { SERVED_SCHEMA_VERSIONS } from '../../shared/deployment/deployment_schema_version.ts';
import { DeploymentLayer } from '../../shared/file_layer/deployment_layer.ts';
import { isTombstone, type Tree, type TreeEntry } from '../../shared/file_layer/tree.ts';
import type { RevisionTreeStore } from '../../shared/deployment/revision_tree_store.ts';
import { createPathMatcher } from '../../shared/file_system/path_pattern.ts';
import type { RevisionReadResult } from '../../shared/working_directory/revision_working_directory.ts';
import { UnservedPathError } from '../../shared/file_system/file_errors.ts';
import {
  DEPLOYMENT_SETTINGS_PATH,
  deploymentSettingsFile,
} from '../../shared/deployment/deployment_settings.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

/**
 * Lists {@link LEGACY_PLACEHOLDER} as {@link SETTINGS}, so a test can hold a
 * revision with a dot path that a build before the dot-path rule published.
 */
class LegacyRevisionTrees implements RevisionTreeStore {
  private readonly trees: RevisionTreeStore;

  constructor(trees: RevisionTreeStore) {
    this.trees = trees;
  }

  write(
    id: string,
    tree: readonly FileEntry[],
    changed: readonly File[],
    signal: AbortSignal,
  ): Promise<void> {
    return this.trees.write(id, tree, changed, signal);
  }

  async list(id: string, scope: FileScope, signal: AbortSignal): Promise<Tree> {
    const { entries } = await this.trees.list(id, ALL_FILES, signal);
    const matches = createPathMatcher(scope);
    return {
      entries: new Map(
        [...entries.values()]
          .map((entry) =>
            entry.path === LEGACY_PLACEHOLDER ? { ...entry, path: SETTINGS } : entry,
          )
          .filter((entry) => matches(entry.path))
          .map((entry) => [entry.path, entry]),
      ),
    };
  }

  read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    return this.trees.read(entries, signal);
  }
}

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const hashOf = (string: string) => file('', string).hash;

const KEPT = '@frames/kept.frame.json';
const EDITED = '@frames/edited.frame.json';
const DROPPED = '@frames/dropped.frame.json';
const ADDED = '@frames/added.frame.json';
const SETTINGS = '.claude/settings.json';
const LEGACY_PLACEHOLDER = '@frames/legacy-settings.json';

describe('publishing a draft', () => {
  let root: string;
  let checkout: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  let disk: DiskLayer;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-publication-'));
    checkout = join(root, 'checkout');
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({
        coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
        files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
        areas: DEFAULT_FILE_STORE_AREAS,
      }),
      trees: new LegacyRevisionTrees(new DiskRevisionTrees({ directory: join(root, 'trees') })),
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
    // Publish the checkout's files as the first revision, and record that revision as
    // the checkout's base.
    const initial = await publishFiles([
      file(KEPT, '{"kept":1}'),
      file(EDITED, '{"edited":1}'),
      file(DROPPED, '{"dropped":1}'),
    ]);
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

  /**
   * Publishes a revision the way another checkout would. The revision has the
   * served files, with each given file replaced, or deleted when its text is
   * `null`.
   */
  async function publishElsewhere(files: Record<string, string | null>): Promise<void> {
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
    await publishFiles([...content.values()]);
  }

  async function publishFiles(content: FileEntry[]): Promise<FileEntry[]> {
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content,
      author: { name: 'other', username: 'other' },
      message: 'Elsewhere',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, lifetime.signal);
    return [...plan.tree()];
  }

  async function served(): Promise<Record<string, string>> {
    const snapshot = await history.snapshot(lifetime.signal);
    const files = await history.read([...snapshot.content.entries.values()], lifetime.signal);
    return Object.fromEntries(
      files.map((result) =>
        'file' in result ? [result.file.path, textContents(result.file.contents)] : ['error', ''],
      ),
    );
  }

  function options(draft: DraftFileLayer = disk) {
    return {
      draft,
      history,
      author: { name: 'op', username: 'op' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      rewrite: null,
      schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
      accept: null,
      dryRun: false,
      bumpRequiredVersion: false,
      validate: null,
      install: null,
      contents: null,
      signal: lifetime.signal,
    };
  }

  it('records rewritten files, writes them back to the draft, and keeps an edit made after the plan', async () => {
    await Promise.all([put(EDITED, '{"edited":2}'), put(ADDED, '{"added":1}')]);
    const rewrite = (draft: File) => file(draft.path, `{"rewritten":"${draft.path}"}`);

    const result = await publishDraft({
      ...options(),
      rewrite,
      // An edit after the plan read the draft.
      onPlan: () => put(ADDED, '{"added":"later"}'),
    });

    const replanned = await planPublication({ ...options(), conflicts: 'ours' });
    const servedFiles = await served();
    expect({
      published: 'published' in result,
      served: { [EDITED]: servedFiles[EDITED], [ADDED]: servedFiles[ADDED] },
      checkout: {
        [EDITED]: await readFile(join(checkout, EDITED), 'utf-8'),
        [ADDED]: await readFile(join(checkout, ADDED), 'utf-8'),
      },
      changes: replanned.plan.changes,
    }).toEqual({
      published: true,
      served: {
        [EDITED]: `{"rewritten":"${EDITED}"}`,
        [ADDED]: `{"rewritten":"${ADDED}"}`,
      },
      checkout: { [EDITED]: `{"rewritten":"${EDITED}"}`, [ADDED]: '{"added":"later"}' },
      changes: [{ path: ADDED, kind: 'modified' }],
    });
  });

  it('publishes edits, additions, and tracked deletions; retains other files and records the new base', async () => {
    await Promise.all([
      put(EDITED, '{"edited":2}'),
      put(ADDED, '{"added":1}'),
      put('@frames/.local/draft.frame.json', '{"local":1}'),
      unlink(join(checkout, DROPPED)),
    ]);

    const planned = await planPublication({ ...options(), conflicts: 'ours' });
    expect(planned.plan.changes).toEqual([
      { path: ADDED, kind: 'added' },
      { path: DROPPED, kind: 'deleted' },
      { path: EDITED, kind: 'modified' },
    ]);
    // Only files that differ from the revision are stored again.
    expect(
      planned.plan
        .changed()
        .map((changed) => changed.path)
        .sort(),
    ).toEqual([ADDED, EDITED]);

    expect(planned.local).toEqual(['@frames/.local/draft.frame.json']);

    const result = await publishDraft(options());
    expect('published' in result && result.published.local).toEqual([
      '@frames/.local/draft.frame.json',
    ]);
    expect(await served()).toEqual({
      [ADDED]: '{"added":1}',
      [EDITED]: '{"edited":2}',
      [KEPT]: '{"kept":1}',
    });
    expect(Object.fromEntries((await new TrackedPaths(checkout).read()).paths)).toEqual({
      [ADDED]: hashOf('{"added":1}'),
      [EDITED]: hashOf('{"edited":2}'),
      [KEPT]: hashOf('{"kept":1}'),
    });
  });

  it('publishes the settings file on disk like other draft files', async () => {
    const settingsOf = (cluster: string | null) =>
      textContents(
        deploymentSettingsFile({
          db: { clickhouse: { cluster } },
          collect: { schema: { owner: 'noemata' } },
          integrations: {},
        }).contents,
      );
    const outcome = async () => {
      const result = await publishDraft(options());
      const [kind, report] = Object.entries(result)[0]!;
      return { kind, changes: report.changes };
    };
    await put(DEPLOYMENT_SETTINGS_PATH, settingsOf('default'));
    const added = await outcome();
    const repeated = await outcome();
    await put(DEPLOYMENT_SETTINGS_PATH, settingsOf(null));
    const changed = await outcome();
    expect({
      added,
      repeated,
      changed,
      served: (await served())[DEPLOYMENT_SETTINGS_PATH],
      tracked: [...(await new TrackedPaths(checkout).read()).paths.keys()].sort(),
    }).toEqual({
      added: { kind: 'published', changes: [{ path: DEPLOYMENT_SETTINGS_PATH, kind: 'added' }] },
      repeated: { kind: 'unchanged', changes: [] },
      changed: {
        kind: 'published',
        changes: [{ path: DEPLOYMENT_SETTINGS_PATH, kind: 'modified' }],
      },
      served: settingsOf(null),
      tracked: [DEPLOYMENT_SETTINGS_PATH, DROPPED, EDITED, KEPT],
    });
  });

  it('records the published revision for a current checkout', async () => {
    await put(EDITED, '{"edited":2}');
    const result = await publishDraft(options());
    expect('published' in result).toBe(true);
    const head = await history.headID(lifetime.signal);
    expect(await disk.revision(lifetime.signal)).toBe(head);
    expect('published' in result && result.published.revision.id).toBe(head);
  });

  /** The published files of `tree` by hash. Tombstones delete the files below them. */
  function overlay(below: Map<string, string>, tree: Tree<TreeEntry>): Map<string, string> {
    const files = new Map(below);
    for (const entry of tree.entries.values()) {
      if (isTombstone(entry)) {
        files.delete(entry.path);
      } else {
        files.set(entry.path, entry.hash);
      }
    }
    return files;
  }

  /**
   * The paths where a reader of the checkout, which lists the disk over the
   * deployment at the tracked revision, sees another file than the disk has.
   */
  async function readerDifferences(): Promise<{ tracked: boolean; differs: string[] }> {
    const [revision, changes, deployment, onDisk] = await Promise.all([
      disk.revision(lifetime.signal),
      disk.list(PUBLISHED_FILES, null, lifetime.signal),
      new DeploymentLayer({ history, revision: { tracked: disk } }).list(
        PUBLISHED_FILES,
        null,
        lifetime.signal,
      ),
      disk.listAll(PUBLISHED_FILES, lifetime.signal),
    ]);
    if (changes === 'unchanged' || deployment === 'unchanged') {
      throw new Error('Expected listings without a known token.');
    }
    const reader = overlay(overlay(new Map(), deployment.tree), changes.tree);
    const files = overlay(new Map(), onDisk);
    return {
      tracked: revision !== null,
      differs: [...new Set([...reader.keys(), ...files.keys()])]
        .filter((path) => reader.get(path) !== files.get(path))
        .sort(),
    };
  }

  it('shows a reader of the checkout the files on disk after each change of the tracked revision', async () => {
    const fetch = async () => {
      const plan = await planDraftUpdate({ draft: disk, history, signal: lifetime.signal });
      await applyDraftUpdate({
        plan,
        draft: disk,
        history,
        conflicts: 'keep',
        signal: lifetime.signal,
      });
    };
    const initial = await readerDifferences();
    await put(EDITED, '{"edited":2}');
    await publishDraft(options());
    const published = await readerDifferences();
    await publishElsewhere({ [KEPT]: '{"kept":"elsewhere"}', [ADDED]: '{"added":1}' });
    const headMoved = await readerDifferences();
    await put(EDITED, '{"edited":3}');
    await publishDraft(options());
    const publishedBehind = await readerDifferences();
    await fetch();
    const fetched = await readerDifferences();
    await publishElsewhere({ [EDITED]: '{"edited":"theirs"}' });
    await put(EDITED, '{"edited":"mine"}');
    await resolveDraftPaths({
      draft: disk,
      history,
      paths: [{ path: EDITED, take: 'theirs', expected: hashOf('{"edited":"mine"}') }],
      signal: lifetime.signal,
    });
    const resolved = await readerDifferences();
    await fetch();
    const fetchedAgain = await readerDifferences();
    expect({
      initial,
      published,
      headMoved,
      publishedBehind,
      fetched,
      resolved,
      fetchedAgain,
    }).toEqual({
      initial: { tracked: true, differs: [] },
      published: { tracked: true, differs: [] },
      headMoved: { tracked: true, differs: [] },
      // Without a tracked revision, the reader lists the head below the disk. The head has
      // ADDED, which no update has written to disk yet.
      publishedBehind: { tracked: false, differs: [ADDED] },
      fetched: { tracked: true, differs: [] },
      resolved: { tracked: false, differs: [] },
      fetchedAgain: { tracked: true, differs: [] },
    });
  });

  it('records no tracked revision when the checkout was behind the served revision', async () => {
    await publishElsewhere({ [KEPT]: '{"kept":"elsewhere"}' });
    await put(EDITED, '{"edited":2}');
    const result = await publishDraft(options());
    expect('published' in result && result.published.behind).toEqual([KEPT]);
    // The checkout has the older version of KEPT and the published version of EDITED.
    expect(await disk.revision(lifetime.signal)).toBeNull();
    expect((await new TrackedPaths(checkout).read()).paths.get(EDITED)).toBe(
      hashOf('{"edited":2}'),
    );
  });

  it('keeps the deployment version of a file the draft did not change since its base', async () => {
    await put(ADDED, '{"added":1}');
    await publishElsewhere({ [KEPT]: '{"kept":"elsewhere"}', [DROPPED]: null });

    const planned = await planPublication({ ...options(), conflicts: 'ours' });
    expect(planned.conflicts).toEqual([]);
    expect(planned.behind).toEqual([DROPPED, KEPT]);
    expect(planned.plan.changes).toEqual([{ path: ADDED, kind: 'added' }]);
    expect(
      Object.fromEntries(planned.plan.tree().map((entry) => [entry.path, entry.hash])),
    ).toEqual({
      [ADDED]: hashOf('{"added":1}'),
      [EDITED]: hashOf('{"edited":1}'),
      [KEPT]: hashOf('{"kept":"elsewhere"}'),
    });
  });

  it('refuses conflicts, in a dry run too', async () => {
    await Promise.all([
      put(EDITED, '{"edited":"here"}'),
      put(KEPT, '{"kept":"here"}'),
      unlink(join(checkout, DROPPED)),
      put('@frames/both.frame.json', '{"both":"here"}'),
    ]);
    await publishElsewhere({
      [EDITED]: '{"edited":"elsewhere"}',
      [KEPT]: null,
      [DROPPED]: '{"dropped":"elsewhere"}',
      '@frames/both.frame.json': '{"both":"elsewhere"}',
    });
    const before = await served();

    const conflicts = [
      { kind: 'first-run-divergent', path: '@frames/both.frame.json' },
      { kind: 'deleted-locally-edited-remotely', path: DROPPED },
      { kind: 'both-edited', path: EDITED },
      { kind: 'edited-locally-deleted-remotely', path: KEPT },
    ];
    const sorted = (result: PublishDraftResult) =>
      'conflicted' in result && {
        changes: result.conflicted.changes,
        conflicts: [...result.conflicted.conflicts].sort((a, b) => a.path.localeCompare(b.path)),
      };
    const refused = await publishDraft(options());
    // Every change is a conflict, so the refused plan has no changes.
    const dryRun = await publishDraft({ ...options(), dryRun: true });
    expect({ refused: sorted(refused), dryRun: sorted(dryRun) }).toEqual({
      refused: { changes: [], conflicts },
      dryRun: { changes: [], conflicts },
    });
    expect(await served()).toEqual(before);
  });

  it('publishes nothing and records no base when validation rejects the revision', async () => {
    await put(EDITED, '{"edited":2}');
    const validate = vi.fn(async () => false);
    const result = await publishDraft({ ...options(), validate });
    expect(Object.keys(result)).toEqual(['invalid']);
    expect(validate).toHaveBeenCalledOnce();
    expect((await served())[EDITED]).toBe('{"edited":1}');
    expect((await new TrackedPaths(checkout).read()).paths.get(EDITED)).toBe(
      hashOf('{"edited":1}'),
    );
  });

  it('installs after validation, activates before the head moves, and settles after it moved', async () => {
    await put(EDITED, '{"edited":2}');
    const before = (await history.snapshot(lifetime.signal)).revision!.id;
    const events: string[] = [];
    const head = async () =>
      (await history.snapshot(lifetime.signal)).revision!.id === before ? 'old head' : 'new head';
    const result = await publishDraft({
      ...options(),
      validate: async () => {
        events.push('validate');
        return true;
      },
      install: async () => {
        events.push(`install, ${await head()}`);
        return {
          activate: async () => {
            events.push(`activate, ${await head()}`);
          },
          settle: async () => {
            events.push(`settle, ${await head()}`);
          },
          release: async () => {
            events.push(`release, ${await head()}`);
          },
        };
      },
    });
    expect(Object.keys(result)).toEqual(['published']);
    expect(events).toEqual([
      'validate',
      'install, old head',
      'activate, old head',
      'settle, new head',
      'release, new head',
    ]);
  });

  it('asks the installation for its plan in a dry run, and publishes nothing', async () => {
    await put(EDITED, '{"edited":2}');
    const modes: string[] = [];
    const activate = vi.fn(async () => {});
    const result = await publishDraft({
      ...options(),
      dryRun: true,
      install: async (_directory, _signal, mode) => {
        modes.push(mode);
        return { activate, settle: async () => {}, release: async () => {} };
      },
    });
    expect(Object.keys(result)).toEqual(['planned']);
    expect({ modes, activated: activate.mock.calls.length }).toEqual({
      modes: ['plan'],
      activated: 0,
    });
    expect((await served())[EDITED]).toBe('{"edited":1}');
  });

  it('publishes nothing when the installation fails', async () => {
    await put(EDITED, '{"edited":2}');
    await expect(
      publishDraft({
        ...options(),
        install: async () => {
          throw new Error('Missing grants');
        },
      }),
    ).rejects.toThrow('Missing grants');
    expect((await served())[EDITED]).toBe('{"edited":1}');
    expect((await new TrackedPaths(checkout).read()).paths.get(EDITED)).toBe(
      hashOf('{"edited":1}'),
    );
  });

  it('retries a failed activation without settling the draft or moving the head', async () => {
    await put(EDITED, '{"edited":2}');
    const before = await history.headID(lifetime.signal);
    const activate = vi.fn(async () => {}).mockRejectedValueOnce(new Error('View swap failed'));
    const settle = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const retry = { ...options(), install: async () => ({ activate, settle, release }) };
    await expect(publishDraft(retry)).rejects.toThrow('View swap failed');
    expect({
      head: await history.headID(lifetime.signal),
      base: (await new TrackedPaths(checkout).read()).paths.get(EDITED),
      settled: settle.mock.calls.length,
      released: release.mock.calls.length,
    }).toEqual({ head: before, base: hashOf('{"edited":1}'), settled: 0, released: 1 });
    const result = await publishDraft(retry);
    expect({
      outcome: Object.keys(result),
      content: (await served())[EDITED],
      settled: settle.mock.calls.length,
      released: release.mock.calls.length,
    }).toEqual({ outcome: ['published'], content: '{"edited":2}', settled: 1, released: 2 });
  });

  it('resumes failed post-publication work without creating another revision', async () => {
    await put(EDITED, '{"edited":2}');
    const settle = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Async resource failed'));
    const release = vi.fn(async () => {});
    const retry = {
      ...options(),
      install: async () => ({ activate: async () => {}, settle, release }),
    };
    await expect(publishDraft(retry)).rejects.toThrow('Async resource failed');
    const before = await history.headID(lifetime.signal);
    const result = await publishDraft(retry);
    expect({
      outcome: Object.keys(result),
      head: await history.headID(lifetime.signal),
      content: (await served())[EDITED],
      settled: settle.mock.calls.length,
      released: release.mock.calls.length,
    }).toEqual({
      outcome: ['unchanged'],
      head: before,
      content: '{"edited":2}',
      settled: 2,
      released: 2,
    });
  });

  it('does not activate an installation whose head compare-and-swap is lost, and releases it', async () => {
    await put(EDITED, '{"edited":2}');
    const activate = vi.fn(async () => {});
    const settle = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    await expect(
      publishDraft({
        ...options(),
        install: async () => {
          // Another publication moves the head after this one was planned.
          await publishElsewhere({ [KEPT]: '{"kept":"elsewhere"}' });
          return { activate, settle, release };
        },
      }),
    ).rejects.toSatisfy(StaleDeploymentError.is);
    expect({
      activate: activate.mock.calls.length,
      settle: settle.mock.calls.length,
      release: release.mock.calls.length,
    }).toEqual({ activate: 0, settle: 0, release: 1 });
  });

  it('publishes from one listing of the draft without watching it', async () => {
    await put(EDITED, '{"edited":2}');
    const watch = vi.spyOn(disk, 'watch');
    const list = vi.spyOn(disk, 'list');
    const result = await publishDraft(options());
    expect({
      outcome: Object.keys(result),
      watched: watch.mock.calls.length,
      listed: list.mock.calls.length,
    }).toEqual({ outcome: ['published'], watched: 0, listed: 1 });
  });

  it('records the served revision as the base when the draft has no changes', async () => {
    await publishElsewhere({ [KEPT]: '{"kept":"elsewhere"}' });
    await put(KEPT, '{"kept":"elsewhere"}');
    const result = await publishDraft(options());
    expect('unchanged' in result && result.unchanged.changes).toEqual([]);
    expect((await new TrackedPaths(checkout).read()).paths.get(KEPT)).toBe(
      hashOf('{"kept":"elsewhere"}'),
    );
  });

  it('installs the served revision again when the draft has no changes, without moving the head', async () => {
    const before = (await history.snapshot(lifetime.signal)).revision!.id;
    const events: string[] = [];
    const head = async () =>
      (await history.snapshot(lifetime.signal)).revision!.id === before ? 'served' : 'moved';
    const install = async (_directory: unknown, _signal: AbortSignal, mode: string) => {
      events.push(`${mode}, ${await head()}`);
      return {
        activate: async () => {
          events.push(`activate, ${await head()}`);
        },
        settle: async () => {
          events.push(`settle, ${await head()}`);
        },
        release: async () => {
          events.push(`release, ${await head()}`);
        },
      };
    };
    const dryRun = await publishDraft({ ...options(), dryRun: true, install });
    const result = await publishDraft({ ...options(), install });
    expect({ outcomes: [Object.keys(dryRun), Object.keys(result)], events }).toEqual({
      outcomes: [['unchanged'], ['unchanged']],
      events: [
        'plan, served',
        'install, served',
        'activate, served',
        'settle, served',
        'release, served',
      ],
    });
  });

  it('distinguishes an addition on both sides from a file without a known base', async () => {
    const memory = new MemoryLayer({
      id: 'draft',
      files: [file(ADDED, 'mine'), file('@frames/gone.json', 'x')],
    });
    await memory.apply([{ delete: { path: '@frames/gone.json' } }], lifetime.signal);
    // The draft added both paths when the deployment had neither.
    const bases: DraftBases = new Map([
      [ADDED, null],
      ['@frames/gone.json', null],
    ]);
    const settle = vi.fn(async () => {});
    const draft: DraftFileLayer = {
      id: memory.id,
      serves: memory.serves,
      writes: memory.writes,
      list: (scope, known, signal) => memory.list(scope, known, signal),
      read: (entries, signal) => memory.read(entries, signal),
      apply: (mutations, signal) => memory.apply(mutations, signal),
      materialized: false,
      bases: async () => bases,
      revision: async () => null,
      settle,
      resolve: async () => [],
    };
    await publishElsewhere({ [ADDED]: 'theirs', '@frames/gone.json': 'theirs' });

    const planned = await planPublication({ ...options(draft), conflicts: 'ours' });
    expect(planned.conflicts).toEqual([{ kind: 'both-added', path: ADDED }]);
    // The draft deleted a file it had added. The revision has the file that the
    // deployment added after the draft's base.
    expect(planned.behind).toEqual(['@frames/gone.json']);
    expect(planned.settlement).toEqual({
      published: [{ path: ADDED, hash: hashOf('mine') }],
      deleted: [],
    });
  });

  /** Publishes a revision that also holds {@link SETTINGS}, as a build before the dot-path rule could. */
  async function publishLegacySettings(): Promise<string> {
    await publishElsewhere({ [LEGACY_PLACEHOLDER]: '{"hooks":{}}' });
    return hashOf('{"hooks":{}}');
  }

  it('publishes over a revision that holds a dot path, and leaves the dot path out', async () => {
    await publishLegacySettings();
    await put(EDITED, '{"edited":2}');

    const planned = await planPublication({ ...options(), conflicts: 'ours' });
    expect(planned.plan.changes).toEqual([
      { path: SETTINGS, kind: 'deleted' },
      { path: EDITED, kind: 'modified' },
    ]);
    await publishDraft(options());
    expect(await served()).toEqual({
      [DROPPED]: '{"dropped":1}',
      [EDITED]: '{"edited":2}',
      [KEPT]: '{"kept":1}',
    });
  });

  it('does not list or read a dot path that a revision holds, by path or by hash', async () => {
    const hash = await publishLegacySettings();
    const layer = new DeploymentLayer({ history, revision: 'latest' });
    const listing = await layer.list({ patterns: ['**/*'], exclude: [] }, null, lifetime.signal);
    const reads = [
      ...(await layer.read(
        [
          { path: SETTINGS, hash: null },
          { path: SETTINGS, hash },
        ],
        lifetime.signal,
      )),
      ...(await history.read([{ path: SETTINGS, hash }], lifetime.signal)),
    ];
    expect({
      listed: listing === 'unchanged' ? 'unchanged' : [...listing.tree.entries.keys()].sort(),
      reads: reads.map((result) => 'error' in result && UnservedPathError.is(result.error)),
    }).toEqual({ listed: [DROPPED, EDITED, KEPT], reads: [true, true, true] });
  });
});
