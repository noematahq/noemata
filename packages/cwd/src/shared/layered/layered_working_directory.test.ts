import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_FILES,
  fileMutationPath,
  type DraftFileLayer,
  type FileLayer,
  type FileLayerMutation,
  type FileMutation,
  type FileScope,
  type WatchableFileLayer,
  type WritableFileLayer,
} from '../file_layer/file_layer.ts';
import { listingToken } from '../file_layer/listing_token.ts';
import { localOnly } from '../file_layer/local_only.ts';
import { MemoryLayer } from '../file_layer/memory_layer.ts';
import { WorkingDirectoryLayer } from '../file_layer/working_directory_layer.ts';
import {
  areaScope,
  DEFAULT_FILE_STORE_AREAS,
  WORKFLOW_STATE_AREA,
} from '../file_store/file_store_areas.ts';
import type { File } from '../file_system/file.ts';
import { FileNotFoundError, StaleContentError } from '../file_system/file_errors.ts';
import { withHash } from '../file_system/file_hash.ts';
import type { FileFindOptions, FileFindResult } from '../file_system/file_operation.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { WorkingDirectory } from '../working_directory/working_directory.ts';
import type { FileChange, FileTree, FileTreeUpdate } from '../file_tree/file_tree.ts';
import { MemoryFileContentCache } from './file_content_cache.ts';
import { LayeredWorkingDirectory } from './layered_working_directory.ts';
import { UnwritablePathError } from './layered_working_directory_errors.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('pages/index.page.json', 'published page');
const QUERY = file('queries/errors.sql', 'SELECT 1');
const NOTES = file('.local/notes.md', 'notes');

function serializeTree(tree: FileTree): Record<string, string> {
  return Object.fromEntries(
    [...tree.entries.values()]
      .map((entry) => [entry.path, `${entry.layer}:${entry.hash}`] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** `layer` without its writes, as a published layer is: a write to its paths goes nowhere. */
function readOnly(layer: MemoryLayer): FileLayer & WatchableFileLayer {
  return {
    id: layer.id,
    serves: layer.serves,
    list: (scope, known, signal) => layer.list(scope, known, signal),
    read: (entries, signal) => layer.read(entries, signal),
    watch: (listener) => layer.watch(listener),
  };
}

/** `layer` without its `watch`, as a layer that announces no changes is. */
function unwatched(layer: MemoryLayer): WritableFileLayer {
  return {
    id: layer.id,
    serves: layer.serves,
    writes: layer.writes,
    list: (scope, known, signal) => layer.list(scope, known, signal),
    read: (entries, signal) => layer.read(entries, signal),
    apply: (mutations, signal) => layer.apply(mutations, signal),
  };
}

function describeBase(mutation: FileLayerMutation): string {
  return `${fileMutationPath(mutation)}: ${mutation.base === undefined ? 'none' : mutation.base}`;
}

function serializeChanges(changes: readonly FileChange[]): string[] {
  return changes
    .map(
      ({ path, prev, next }) =>
        `${path}: ${prev === null ? '-' : `${prev.layer}:${prev.hash}`} -> ${next === null ? '-' : `${next.layer}:${next.hash}`}`,
    )
    .sort();
}

describe('LayeredWorkingDirectory', () => {
  let lifetime: AbortController;
  let deployment: MemoryLayer;
  let draft: MemoryLayer;
  let onRefreshError: ReturnType<typeof vi.fn<(error: Error) => void>>;

  beforeEach(() => {
    lifetime = new AbortController();
    deployment = new MemoryLayer({ id: 'deployment', files: [PAGE, QUERY] });
    draft = new MemoryLayer({ id: 'draft', files: [] });
    onRefreshError = vi.fn();
  });
  afterEach(() => lifetime.abort());

  function open(
    layers: readonly FileLayer[] = [draft, readOnly(deployment)],
    contents: MemoryFileContentCache | null = null,
  ): LayeredWorkingDirectory {
    return new LayeredWorkingDirectory({
      layers,
      scope: ALL_FILES,
      contents,
      onRefreshError,
      signal: lifetime.signal,
    });
  }

  it('starts empty and resolves each path to the highest layer that holds it', async () => {
    const edited = file(PAGE.path, 'draft page');
    await draft.apply(
      [{ write: edited }, { write: NOTES }, { delete: { path: QUERY.path } }],
      lifetime.signal,
    );
    const wd = open();
    expect(serializeTree(wd.tree)).toEqual({});
    const { prev, next, changes } = await wd.refresh(lifetime.signal);
    expect(prev.entries.size).toBe(0);
    expect(serializeTree(next)).toEqual({
      [NOTES.path]: `draft:${NOTES.hash}`,
      [PAGE.path]: `draft:${edited.hash}`,
    });
    expect(serializeChanges(changes)).toEqual([
      `${NOTES.path}: - -> draft:${NOTES.hash}`,
      `${PAGE.path}: - -> draft:${edited.hash}`,
    ]);
    const all = wd.select(ALL_FILES);
    expect(await all.read([PAGE.path, NOTES.path], lifetime.signal)).toEqual([edited, NOTES]);
    await expect(all.read([QUERY.path], lifetime.signal)).rejects.toSatisfy(FileNotFoundError.is);
  });

  it('gives a scheduler the local files of a draft over the deployment', async () => {
    await draft.apply(
      [{ write: file(PAGE.path, 'draft page') }, { write: NOTES }],
      lifetime.signal,
    );
    const wd = open([localOnly(draft), readOnly(deployment)]);
    expect(serializeTree((await wd.refresh(lifetime.signal)).next)).toEqual({
      [NOTES.path]: `local(draft):${NOTES.hash}`,
      [PAGE.path]: `deployment:${PAGE.hash}`,
      [QUERY.path]: `deployment:${QUERY.hash}`,
    });
  });

  it('keeps the tree and its id when no layer changed, and shares one listing among concurrent calls', async () => {
    const wd = open();
    const list = vi.spyOn(deployment, 'list');
    const [first, second] = await Promise.all([
      wd.refresh(lifetime.signal),
      wd.refresh(lifetime.signal),
    ]);
    expect(list).toHaveBeenCalledOnce();
    expect(second.next).toBe(first.next);
    const again = await wd.refresh(lifetime.signal);
    expect(again).toEqual({ prev: first.next, next: first.next, changes: [] });
  });

  it('reports the token of each layer it listed', async () => {
    const wd = open();
    const before = wd.listingToken(deployment.id);
    await wd.refresh(lifetime.signal);
    const listed = await deployment.list(ALL_FILES, null, lifetime.signal);
    expect({
      before,
      after: wd.listingToken(deployment.id),
      unknown: wd.listingToken('none'),
    }).toEqual({
      before: null,
      after: listed === 'unchanged' ? null : listed.token,
      unknown: null,
    });
  });

  it('holds earlier trees at their hashes after a later refresh', async () => {
    const wd = open();
    const before = (await wd.refresh(lifetime.signal)).next;
    const edited = file(PAGE.path, 'republished');
    await deployment.apply([{ write: edited }], lifetime.signal);
    const after = (await wd.refresh(lifetime.signal)).next;
    expect(after.id).not.toBe(before.id);
    expect(before.entries.get(PAGE.path)?.hash).toBe(PAGE.hash);
    expect(after.entries.get(PAGE.path)?.hash).toBe(edited.hash);
    // The layer no longer holds the earlier contents, so a read at the earlier entry fails.
    await expect(
      wd.contents.read([before.entries.get(PAGE.path)!], lifetime.signal),
    ).rejects.toSatisfy(FileNotFoundError.is);
  });

  it('refreshes when a watchable layer changes and notifies the selections the change touches', async () => {
    const wd = open();
    await wd.refresh(lifetime.signal);
    const page = wd.select({ patterns: [PAGE.path], exclude: [] });
    const pages: (string | null)[] = [];
    const unsubscribe = page.subscribe((update) =>
      pages.push(update.next.entries.get(PAGE.path)?.hash ?? null),
    );
    const queries = vi.fn<(update: FileTreeUpdate) => void>();
    wd.select({ patterns: ['queries/**'], exclude: [] }).subscribe(queries);

    const edited = file(PAGE.path, 'draft page');
    await draft.apply([{ write: edited }], lifetime.signal);
    await vi.waitFor(() => expect(pages).toEqual([edited.hash]));
    expect(page.entry(PAGE.path)).toEqual({ path: PAGE.path, hash: edited.hash, layer: 'draft' });
    expect(await page.read([PAGE.path], lifetime.signal)).toEqual([edited]);
    expect(queries).not.toHaveBeenCalled();

    await deployment.apply([{ delete: { path: QUERY.path } }], lifetime.signal);
    await vi.waitFor(() => expect(queries).toHaveBeenCalledOnce());
    const [update] = queries.mock.calls[0]!;
    expect(serializeChanges(update.changes)).toEqual([
      `${QUERY.path}: deployment:${QUERY.hash} -> -`,
    ]);
    expect([...update.prev.entries.keys()]).toEqual([QUERY.path]);
    expect(update.next.entries.size).toBe(0);
    unsubscribe();
    draft.discard([PAGE.path]);
    await vi.waitFor(() => expect(wd.tree.entries.get(PAGE.path)?.layer).toBe('deployment'));
    expect(pages).toEqual([edited.hash]);
    expect(page.entry('absent.json')).toBeNull();
    expect(onRefreshError).not.toHaveBeenCalled();
  });

  it('never lists a layer whose scope cannot intersect its own, and still reads its entries', async () => {
    const shared = new MemoryLayer({
      id: 'shared',
      files: [],
      scope: { patterns: ['.shared/**'], exclude: [] },
    });
    const state = file('.shared/workflows/a/b/state.json', '{}');
    await shared.apply([{ write: state }], lifetime.signal);
    const list = vi.spyOn(shared, 'list');
    const pages = new LayeredWorkingDirectory({
      layers: [draft, shared, readOnly(deployment)],
      scope: { patterns: ['pages/**'], exclude: [] },
      contents: null,
      onRefreshError,
      signal: lifetime.signal,
    });
    expect(serializeTree((await pages.refresh(lifetime.signal)).next)).toEqual({
      [PAGE.path]: `deployment:${PAGE.hash}`,
    });
    // The write still reaches the layer, and the entry is read from it by path and hash.
    expect(
      await pages.mutate(
        [
          {
            write: { ...file('.shared/workflows/a/b/next.json', '{}'), condition: { always: {} } },
          },
        ],
        lifetime.signal,
      ),
    ).toEqual([{ success: {} }]);
    expect(await pages.contents.read([state], lifetime.signal)).toEqual([state]);
    expect(list).not.toHaveBeenCalled();
  });

  it('reports a file that moved between layers as a change without new contents', async () => {
    const wd = open();
    await wd.refresh(lifetime.signal);
    await draft.apply([{ write: PAGE }], lifetime.signal);
    const { changes } = await wd.refresh(lifetime.signal);
    expect(serializeChanges(changes)).toEqual([
      `${PAGE.path}: deployment:${PAGE.hash} -> draft:${PAGE.hash}`,
    ]);
  });

  it('lists again when a layer changed during a refresh', async () => {
    const wd = open();
    const list = deployment.list.bind(deployment);
    const edited = file(PAGE.path, 'draft page');
    vi.spyOn(deployment, 'list').mockImplementationOnce(async (scope, known, signal) => {
      const listing = await list(scope, known, signal);
      await draft.apply([{ write: edited }], signal);
      return listing;
    });
    await wd.refresh(lifetime.signal);
    await vi.waitFor(() => expect(wd.tree.entries.get(PAGE.path)?.hash).toBe(edited.hash));
  });

  it('holds no subscription to a watchable layer with watch: false', async () => {
    const listeners = new Set<() => void>();
    const watched: FileLayer & WatchableFileLayer = {
      ...readOnly(deployment),
      watch: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const wd = new LayeredWorkingDirectory({
      layers: [watched],
      scope: ALL_FILES,
      contents: null,
      onRefreshError,
      signal: lifetime.signal,
      watch: false,
    });
    await wd.refresh(lifetime.signal);
    expect(listeners.size).toBe(0);
  });

  it('lists once when several layers announce a change in the same task', async () => {
    const announcements = new Set<() => void>();
    /** `layer` announcing the changes of one shared source, as the browser's layers do. */
    const announced = (layer: MemoryLayer): FileLayer & WatchableFileLayer => ({
      ...readOnly(layer),
      watch: (listener) => {
        announcements.add(listener);
        return () => announcements.delete(listener);
      },
    });
    const wd = open([announced(draft), announced(deployment)]);
    await wd.refresh(lifetime.signal);
    const listDraft = vi.spyOn(draft, 'list');
    const listDeployment = vi.spyOn(deployment, 'list');

    await draft.apply([{ write: NOTES }], lifetime.signal);
    announcements.forEach((announce) => announce());
    await vi.waitFor(() => expect(wd.tree.entries.has(NOTES.path)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect([listDraft.mock.calls.length, listDeployment.mock.calls.length]).toEqual([1, 1]);
  });

  it('reports the error of a refresh that a layer change started', async () => {
    const wd = open();
    await wd.refresh(lifetime.signal);
    vi.spyOn(deployment, 'list').mockRejectedValueOnce(new Error('unavailable'));
    await draft.apply([{ write: NOTES }], lifetime.signal);
    await vi.waitFor(() => expect(onRefreshError).toHaveBeenCalledOnce());
    expect(onRefreshError.mock.calls[0]![0].message).toBe('unavailable');
    expect(wd.tree.entries.has(NOTES.path)).toBe(false);
  });

  it('checks conditions against every layer and writes to the draft', async () => {
    const wd = open();
    const edited = file(PAGE.path, 'draft page');
    const results = await wd.mutate(
      [
        { write: { ...edited, condition: { ifMatch: PAGE.hash } } },
        { write: { ...NOTES, condition: { ifAbsent: {} } } },
        { delete: { path: QUERY.path, condition: { ifMatch: QUERY.hash } } },
        { delete: { path: 'absent.json', condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(results).toEqual([{ success: {} }, { success: {} }, { success: {} }, { success: {} }]);
    expect(serializeTree(wd.tree)).toEqual({
      [NOTES.path]: `draft:${NOTES.hash}`,
      [PAGE.path]: `draft:${edited.hash}`,
    });
    const listing = await draft.list(ALL_FILES, null, lifetime.signal);
    expect(listing !== 'unchanged' && [...listing.tree.entries.keys()].sort()).toEqual([
      NOTES.path,
      PAGE.path,
      QUERY.path,
    ]);
  });

  it('applies the mutations whose conditions hold and reports the failed ones', async () => {
    const wd = open();
    const apply = vi.spyOn(draft, 'apply');
    const results = await wd.mutate(
      [
        { write: { ...file('new.json', '{}'), condition: { always: {} } } },
        { write: { ...file(PAGE.path, 'x'), condition: { ifMatch: 'stale' } } },
        { write: { ...file(QUERY.path, 'x'), condition: { ifAbsent: {} } } },
      ],
      lifetime.signal,
    );
    expect(
      results.map((result) =>
        'error' in result && StaleContentError.is(result.error)
          ? [result.error.path, result.error.expectedHash, result.error.actualHash]
          : result,
      ),
    ).toEqual([{ success: {} }, [PAGE.path, 'stale', PAGE.hash], [QUERY.path, null, QUERY.hash]]);
    expect(
      apply.mock.calls.map(([mutations]) => mutations.map((m) => 'write' in m && m.write.path)),
    ).toEqual([['new.json']]);
    expect(wd.tree.entries.get('new.json')?.layer).toBe('draft');
  });

  it('takes the mutations that landed into the tree and the cache without a listing', async () => {
    const cache = new MemoryFileContentCache({ maxBytes: 1024 * 1024, maxEntryBytes: 64 * 1024 });
    const silent = unwatched(draft);
    const wd = open([silent, readOnly(deployment)], cache);
    await wd.refresh(lifetime.signal);
    const updates: string[][] = [];
    wd.subscribe((update) => updates.push(serializeChanges(update.changes)));
    const lists = [vi.spyOn(silent, 'list'), vi.spyOn(deployment, 'list')];
    const read = vi.spyOn(silent, 'read');
    const before = wd.tree;
    const results = await wd.mutate(
      [
        { write: { ...NOTES, condition: { always: {} } } },
        { write: { ...file(PAGE.path, 'draft page'), condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(results).toEqual([{ success: {} }, { success: {} }]);
    expect(lists.map((list) => list.mock.calls.length)).toEqual([0, 0]);
    expect(wd.tree.id).not.toBe(before.id);
    expect(serializeTree(wd.tree)).toEqual({
      [NOTES.path]: `draft:${NOTES.hash}`,
      [PAGE.path]: `draft:${file(PAGE.path, 'draft page').hash}`,
      [QUERY.path]: `deployment:${QUERY.hash}`,
    });
    expect(updates).toEqual([
      [
        `${NOTES.path}: - -> draft:${NOTES.hash}`,
        `${PAGE.path}: deployment:${PAGE.hash} -> draft:${file(PAGE.path, 'draft page').hash}`,
      ],
    ]);
    expect(await wd.contents.read([wd.tree.entries.get(NOTES.path)!], lifetime.signal)).toEqual([
      NOTES,
    ]);
    expect(read).not.toHaveBeenCalled();
    // The layer holds what the tree shows, so the next listing changes nothing.
    expect((await wd.refresh(lifetime.signal)).changes).toEqual([]);
  });

  it('hides a lower entry behind a landed delete and lists again with the token of the written tree', async () => {
    const silent = unwatched(draft);
    const wd = open([silent, readOnly(deployment)]);
    await wd.refresh(lifetime.signal);
    const updates: string[][] = [];
    wd.subscribe((update) => updates.push(serializeChanges(update.changes)));
    await wd.mutate(
      [
        { delete: { path: PAGE.path, condition: { always: {} } } },
        { write: { ...NOTES, condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(serializeTree(wd.tree)).toEqual({
      [NOTES.path]: `draft:${NOTES.hash}`,
      [QUERY.path]: `deployment:${QUERY.hash}`,
    });
    expect(updates).toEqual([
      [`${NOTES.path}: - -> draft:${NOTES.hash}`, `${PAGE.path}: deployment:${PAGE.hash} -> -`],
    ]);
    const written = listingToken({
      entries: new Map([
        [PAGE.path, { path: PAGE.path, deleted: true }],
        [NOTES.path, { path: NOTES.path, hash: NOTES.hash }],
      ]),
    });
    expect(wd.listingToken(silent.id)).toBe(written);
    const list = vi.spyOn(silent, 'list');
    await wd.refresh(lifetime.signal);
    expect(list.mock.calls.map(([, known]) => known)).toEqual([written]);
  });

  it('reads the current contents of a path from the layer that owns it, past the cache', async () => {
    const cache = new MemoryFileContentCache({ maxBytes: 1024 * 1024, maxEntryBytes: 64 * 1024 });
    const wd = open([draft, readOnly(deployment)], cache);
    const read = vi.spyOn(draft, 'read');
    // Nothing listed: the draft is the layer that would take a write to the path.
    await draft.apply([{ write: NOTES }], lifetime.signal);
    const [first] = await wd.contents.read([{ path: NOTES.path, hash: null }], lifetime.signal);
    expect(first).toEqual(NOTES);
    const edited = file(NOTES.path, 'edited notes');
    await draft.apply([{ write: edited }], lifetime.signal);
    const [second] = await wd.contents.read([{ path: NOTES.path, hash: null }], lifetime.signal);
    expect(second).toEqual(edited);
    expect(read).toHaveBeenCalledTimes(2);
    // Both files went to the cache under their hashes.
    expect(await wd.contents.read([NOTES, edited], lifetime.signal)).toEqual([NOTES, edited]);
    expect(read).toHaveBeenCalledTimes(2);
    await expect(
      wd.contents.read([{ path: 'absent.md', hash: null }], lifetime.signal),
    ).rejects.toSatisfy(FileNotFoundError.is);
  });

  it('reads a current path from the highest layer that holds it, and a tombstone hides the layers below', async () => {
    const wd = open([draft, readOnly(deployment)]);
    // Nothing listed: the draft does not hold the page, so the deployment answers.
    expect(await wd.contents.read([{ path: PAGE.path, hash: null }], lifetime.signal)).toEqual([
      PAGE,
    ]);
    await draft.apply([{ delete: { path: PAGE.path } }], lifetime.signal);
    await expect(
      wd.contents.read([{ path: PAGE.path, hash: null }], lifetime.signal),
    ).rejects.toSatisfy(FileNotFoundError.is);
    // A hashed entry that names no layer is located the same way.
    expect(await wd.contents.read([QUERY], lifetime.signal)).toEqual([QUERY]);
  });

  it('reads current contents from a layer that took the path after the tree was listed', async () => {
    const wd = open([unwatched(draft), readOnly(deployment)]);
    await wd.refresh(lifetime.signal);
    expect(wd.tree.entries.get(PAGE.path)?.layer).toBe('deployment');
    const edited = file(PAGE.path, 'draft page');
    await draft.apply([{ write: edited }], lifetime.signal);
    expect(await wd.contents.read([{ path: PAGE.path, hash: null }], lifetime.signal)).toEqual([
      edited,
    ]);
    await draft.apply([{ delete: { path: PAGE.path } }], lifetime.signal);
    await expect(
      wd.contents.read([{ path: PAGE.path, hash: null }], lifetime.signal),
    ).rejects.toSatisfy(FileNotFoundError.is);
    // The tree still lists the deployment's copy, and a read at that entry still finds it.
    expect(await wd.contents.read([wd.tree.entries.get(PAGE.path)!], lifetime.signal)).toEqual([
      PAGE,
    ]);
  });

  it('keeps a write that landed while a listing was in flight', async () => {
    const silent = unwatched(draft);
    const delayed: FileLayer = { ...silent };
    const wd = open([delayed, readOnly(deployment)]);
    await wd.refresh(lifetime.signal);
    const stale = Promise.withResolvers<void>();
    delayed.list = async (scope, known, signal) => {
      const listing = await silent.list(scope, known, signal);
      await stale.promise;
      return listing;
    };
    // The listing captures the draft before the write and completes after it.
    const listing = wd.refresh(lifetime.signal);
    await wd.mutate([{ write: { ...NOTES, condition: { always: {} } } }], lifetime.signal);
    expect(wd.tree.entries.get(NOTES.path)?.hash).toBe(NOTES.hash);
    stale.resolve();
    await listing;
    expect(wd.tree.entries.get(NOTES.path)?.hash).toBe(NOTES.hash);
    expect((await wd.refresh(lifetime.signal)).changes).toEqual([]);
  });

  it('leaves a directory that has not listed empty after a write', async () => {
    const wd = open([unwatched(draft), readOnly(deployment)]);
    await wd.mutate([{ write: { ...NOTES, condition: { always: {} } } }], lifetime.signal);
    expect(wd.tree.entries.size).toBe(0);
    expect(serializeTree((await wd.refresh(lifetime.signal)).next)).toEqual({
      [NOTES.path]: `draft:${NOTES.hash}`,
      [PAGE.path]: `deployment:${PAGE.hash}`,
      [QUERY.path]: `deployment:${QUERY.hash}`,
    });
  });

  it('sends a draft layer the base of each path it has no entry for', async () => {
    const applied: string[] = [];
    const recording: DraftFileLayer = {
      ...unwatched(draft),
      apply: (mutations, signal) => {
        applied.push(...mutations.map(describeBase));
        return draft.apply(mutations, signal);
      },
      materialized: false,
      bases: async () => new Map(),
      revision: async () => null,
      settle: async () => {},
      resolve: async () => [],
    };
    const wd = open([recording, readOnly(deployment)]);
    // The directory lists its layers before an unconditional write to a draft, to read each base.
    await wd.mutate(
      [
        { write: { ...file(PAGE.path, 'draft page'), condition: { always: {} } } },
        { write: { ...NOTES, condition: { ifAbsent: {} } } },
        { delete: { path: QUERY.path, condition: { ifMatch: QUERY.hash } } },
      ],
      lifetime.signal,
    );
    await wd.mutate(
      [
        { write: { ...file(PAGE.path, 'draft page 2'), condition: { always: {} } } },
        { write: { ...file(QUERY.path, 'SELECT 2'), condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(applied).toEqual([
      `${PAGE.path}: ${PAGE.hash}`,
      `${NOTES.path}: null`,
      `${QUERY.path}: ${QUERY.hash}`,
      // The draft now has an entry for the page and a tombstone for the query.
      `${PAGE.path}: none`,
      `${QUERY.path}: none`,
    ]);
  });

  it('reports a path that no layer accepts, including the settings file', async () => {
    const write = (path: string) => [
      { write: { ...file(path, '{}'), condition: { always: {} } as const } },
    ];
    const [unowned] = await open([readOnly(deployment)]).mutate(
      write('page.json'),
      lifetime.signal,
    );
    expect(
      unowned !== undefined && 'error' in unowned && UnwritablePathError.is(unowned.error),
    ).toBe(true);
    const wd = open();
    const [atomic] = await wd.mutate(write('.shared/deployment/head.json'), lifetime.signal);
    expect(atomic !== undefined && 'error' in atomic && UnwritablePathError.is(atomic.error)).toBe(
      true,
    );
    const [shared] = await wd.mutate(write('.shared/other.json'), lifetime.signal);
    expect(shared !== undefined && 'error' in shared && UnwritablePathError.is(shared.error)).toBe(
      true,
    );
    // Publication writes the settings file; no draft accepts it.
    const [settings] = await wd.mutate(write('.settings.json'), lifetime.signal);
    expect(
      settings !== undefined && 'error' in settings && UnwritablePathError.is(settings.error),
    ).toBe(true);
    expect((await wd.refresh(lifetime.signal)).next.entries.size).toBe(2);
  });

  it('refuses a machine-local path or dot path in any case as unserved, and writes nothing', async () => {
    const apply = vi.spyOn(draft, 'apply');
    const paths = [
      '.env',
      '.ENV',
      'config/.env.production',
      '.data/tracked.json',
      '.DATA/x',
      '.git/hooks/pre-commit',
      '.VSCode/tasks.json',
      '.local/.claude/settings.json',
    ];
    const results = await open().mutate(
      paths.map((path) => ({ write: { ...file(path, 'SECRET=1'), condition: { always: {} } } })),
      lifetime.signal,
    );
    expect({
      refused: results.map((result) => ('error' in result ? result.error.message : 'written')),
      applied: apply.mock.calls.length,
    }).toEqual({
      refused: paths.map(
        (path) => `Path "${path}" holds machine-local state or tool config and is not served`,
      ),
      applied: 0,
    });
  });

  it('passes conditional mutations to a layer that checks conditions itself', async () => {
    const mutate = vi.fn(async (mutations: readonly FileMutation[], signal: AbortSignal) => {
      // No listing precedes the write: the local working directory checks nothing itself.
      expect(list).not.toHaveBeenCalled();
      await draft.apply(
        mutations.map((mutation) =>
          'write' in mutation
            ? { write: withHash({ path: mutation.write.path, contents: mutation.write.contents }) }
            : { delete: { path: mutation.delete.path } },
        ),
        signal,
      );
      return mutations.map(() => ({ success: {} }));
    });
    const list = vi.spyOn(deployment, 'list');
    const remote = Object.assign(draft, { mutate });
    const wd = new LayeredWorkingDirectory({
      layers: [remote, readOnly(deployment)],
      scope: ALL_FILES,
      contents: null,
      onRefreshError,
      signal: lifetime.signal,
    });
    const edited = file(PAGE.path, 'draft page');
    // The local tree is empty, so a local check of this condition would fail.
    const mutation = { write: { ...edited, condition: { ifMatch: PAGE.hash } } };
    expect(await wd.mutate([mutation], lifetime.signal)).toEqual([{ success: {} }]);
    expect(mutate).toHaveBeenCalledExactlyOnceWith([mutation], lifetime.signal);
    expect(wd.tree.entries.get(PAGE.path)).toEqual({
      path: PAGE.path,
      hash: edited.hash,
      layer: 'draft',
    });
  });

  /** A directory whose draft layer checks conditions itself through `mutate`. */
  function openChecking(
    mutate: (mutations: readonly FileMutation[]) => Promise<{ success: {} }[]>,
  ) {
    return new LayeredWorkingDirectory({
      layers: [Object.assign(draft, { mutate }), readOnly(deployment)],
      scope: ALL_FILES,
      contents: null,
      onRefreshError,
      signal: lifetime.signal,
    });
  }
  const write = (path: string) => ({
    write: { ...file(path, path), condition: { always: {} } },
  });

  it('sends calls on disjoint paths in parallel and holds back calls to a path in flight', async () => {
    const gates = new Map<string, () => void>();
    const batches: string[][] = [];
    const mutate = vi.fn(async (mutations: readonly FileMutation[]) => {
      const paths = mutations.map(fileMutationPath);
      batches.push(paths);
      const { promise, resolve } = Promise.withResolvers<void>();
      gates.set(paths.join(), resolve);
      await promise;
      return mutations.map(() => ({ success: {} }));
    });
    const wd = openChecking(mutate);
    const first = wd.mutate([write('a.md')], lifetime.signal);
    await vi.waitFor(() => expect(batches).toHaveLength(1));
    const later = [
      wd.mutate([write('b.md')], lifetime.signal),
      // Waits for the batch of a.md.
      wd.mutate([write('a.md'), write('g.md')], lifetime.signal),
      // g.md is not in flight, but the call above mutates it first.
      wd.mutate([write('g.md')], lifetime.signal),
      // h.md is in no call in flight or waiting, so it is sent at once.
      wd.mutate([write('h.md')], lifetime.signal),
    ];
    await vi.waitFor(() => expect(batches).toEqual([['a.md'], ['b.md'], ['h.md']]));
    gates.get('b.md')!();
    gates.get('h.md')!();
    await Promise.all([later[0], later[3]]);
    expect(batches).toEqual([['a.md'], ['b.md'], ['h.md']]);
    gates.get('a.md')!();
    await vi.waitFor(() => expect(batches).toHaveLength(4));
    expect(batches[3]).toEqual(['a.md', 'g.md']);
    gates.get('a.md,g.md')!();
    await vi.waitFor(() => expect(batches).toHaveLength(5));
    gates.get('g.md')!();
    await Promise.all([first, ...later]);
    expect(batches).toEqual([['a.md'], ['b.md'], ['h.md'], ['a.md', 'g.md'], ['g.md']]);
  });

  it('rejects a call whose layer fails without failing the calls in flight', async () => {
    const { promise: blocked, resolve: unblock } = Promise.withResolvers<void>();
    const mutate = vi.fn(async (mutations: readonly FileMutation[]) => {
      if (fileMutationPath(mutations[0]!) === 'a.md') {
        await blocked;
        return mutations.map(() => ({ success: {} }));
      }
      throw new Error('layer failed');
    });
    const wd = openChecking(mutate);
    const first = wd.mutate([write('a.md')], lifetime.signal);
    await expect(wd.mutate([write('b.md')], lifetime.signal)).rejects.toThrow('layer failed');
    unblock();
    expect(await first).toEqual([{ success: {} }]);
  });

  it('routes each mutation to the first layer whose scope accepts its path', async () => {
    const shared = new MemoryLayer({
      id: 'shared',
      files: [],
      scope: { patterns: ['.shared/**'], exclude: [] },
    });
    const wd = open([draft, shared, readOnly(deployment)]);
    await wd.refresh(lifetime.signal);
    const state = file('.shared/workflows/a/b/state.json', '{}');
    const results = await wd.mutate(
      [
        { write: { ...state, condition: { always: {} } } },
        { write: { ...NOTES, condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(results).toEqual([{ success: {} }, { success: {} }]);
    expect(serializeTree(wd.tree)).toEqual({
      [state.path]: `shared:${state.hash}`,
      [NOTES.path]: `draft:${NOTES.hash}`,
      [PAGE.path]: `deployment:${PAGE.hash}`,
      [QUERY.path]: `deployment:${QUERY.hash}`,
    });
  });

  it('shares one layer read among concurrent readers and serves later reads from the cache', async () => {
    const wd = open(undefined, new MemoryFileContentCache({ maxBytes: 1024, maxEntryBytes: 512 }));
    await wd.refresh(lifetime.signal);
    const all = wd.select(ALL_FILES);
    const read = vi.spyOn(deployment, 'read');
    const results = await Promise.all([
      all.read([PAGE.path, QUERY.path], lifetime.signal),
      all.read([QUERY.path, PAGE.path], lifetime.signal),
    ]);
    expect(results).toEqual([
      [PAGE, QUERY],
      [QUERY, PAGE],
    ]);
    expect(await all.read([PAGE.path], lifetime.signal)).toEqual([PAGE]);
    expect(read.mock.calls.map(([entries]) => entries.map((entry) => entry.path))).toEqual([
      [PAGE.path, QUERY.path],
    ]);
  });

  it('reads the files of separate calls in one microtask with one call per layer', async () => {
    const edited = file(PAGE.path, 'draft page');
    await draft.apply([{ write: edited }], lifetime.signal);
    const wd = open();
    await wd.refresh(lifetime.signal);
    const all = wd.select(ALL_FILES);
    const reads = [vi.spyOn(draft, 'read'), vi.spyOn(deployment, 'read')];
    expect(
      await Promise.all([
        all.read([PAGE.path], lifetime.signal),
        all.read([QUERY.path], lifetime.signal),
        wd.select({ patterns: [PAGE.path], exclude: [] }).read([PAGE.path], lifetime.signal),
      ]),
    ).toEqual([[edited], [QUERY], [edited]]);
    expect(
      reads.map((read) => read.mock.calls.map(([entries]) => entries.map((e) => e.path))),
    ).toEqual([[[PAGE.path]], [[QUERY.path]]]);
  });

  it('cancels the wait of one reader without failing the read another reader shares', async () => {
    const wd = open();
    await wd.refresh(lifetime.signal);
    const all = wd.select(ALL_FILES);
    const gate = Promise.withResolvers<void>();
    const read = deployment.read.bind(deployment);
    vi.spyOn(deployment, 'read').mockImplementation(async (entries, signal) => {
      await gate.promise;
      return read(entries, signal);
    });
    const impatient = new AbortController();
    const cancelled = all.read([PAGE.path], impatient.signal);
    const patient = all.read([PAGE.path], lifetime.signal);
    impatient.abort();
    await expect(cancelled).rejects.toThrow();
    gate.resolve();
    expect(await patient).toEqual([PAGE]);
  });
});

describe('FileSelection', () => {
  it('filters the tree once per directory tree and subscribes to the directory only while it has listeners', async () => {
    const lifetime = new AbortController();
    const deployment = new MemoryLayer({ id: 'deployment', files: [PAGE, QUERY, NOTES] });
    const wd = new LayeredWorkingDirectory({
      layers: [deployment],
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    });
    await wd.refresh(lifetime.signal);
    const subscribe = vi.spyOn(wd, 'subscribe');
    const pages = wd.select({ patterns: ['pages/**'], exclude: [] });
    expect(serializeTree(pages.tree)).toEqual({ [PAGE.path]: `deployment:${PAGE.hash}` });
    expect(pages.tree).toBe(pages.tree);
    expect(pages.tree.id).toBe(wd.tree.id);
    expect(subscribe).not.toHaveBeenCalled();

    const listener = vi.fn();
    const first = pages.subscribe(listener);
    const second = pages.subscribe(listener);
    expect(subscribe).toHaveBeenCalledOnce();
    await deployment.apply([{ delete: { path: NOTES.path } }], lifetime.signal);
    await vi.waitFor(() => expect(wd.tree.entries.has(NOTES.path)).toBe(false));
    // The refresh changed nothing under `pages/`, so the selection kept quiet and its tree.
    expect(listener).not.toHaveBeenCalled();
    expect(serializeTree(pages.tree)).toEqual({ [PAGE.path]: `deployment:${PAGE.hash}` });

    first();
    second();
    const edited = file(PAGE.path, 'edited');
    await deployment.apply([{ write: edited }], lifetime.signal);
    await vi.waitFor(() => expect(wd.tree.entries.get(PAGE.path)?.hash).toBe(edited.hash));
    expect(listener).not.toHaveBeenCalled();
    expect(serializeTree(pages.tree)).toEqual({ [PAGE.path]: `deployment:${edited.hash}` });
    lifetime.abort();
  });
});

describe('MemoryFileContentCache', () => {
  it('evicts the least recently used contents and never retains an oversized file', async () => {
    const lifetime = new AbortController();
    const sized = (path: string, length: number): File => file(path, 'x'.repeat(length));
    const [a, b, c, large] = [sized('a', 10), sized('b', 10), sized('c', 10), sized('large', 40)];
    const cache = new MemoryFileContentCache({ maxBytes: 40, maxEntryBytes: 30 });
    await cache.putMany([a!, b!, large!], lifetime.signal);
    expect(await cache.getMany([a!, large!], lifetime.signal)).toEqual([a, null]);
    await cache.putMany([c!], lifetime.signal);
    expect(await cache.getMany([a!, b!, c!], lifetime.signal)).toEqual([a, null, c]);
  });
});

/** Stores `files` and records each `find` call. Layer listing only calls `find`. */
class RecordingDirectory implements WorkingDirectory {
  readonly finds: FileFindOptions[] = [];
  private readonly files: readonly File[];

  constructor(files: readonly File[]) {
    this.files = files;
  }

  async find(options: FileFindOptions): Promise<FileFindResult> {
    this.finds.push(options);
    const matches = createPathMatcher(options);
    return {
      items: this.files
        .filter((candidate) => matches(candidate.path))
        .map(({ path, hash }) => ({ entry: { path, hash } })),
    };
  }

  read(): never {
    throw new Error('not used');
  }
  write(): never {
    throw new Error('not used');
  }
  delete(): never {
    throw new Error('not used');
  }
  entry(): never {
    throw new Error('not used');
  }
  exists(): never {
    throw new Error('not used');
  }
  search(): never {
    throw new Error('not used');
  }
  bulk(): never {
    throw new Error('not used');
  }
}

const AREA_FILES = [
  file('.shared/workflows/checks/errors/state-1.txt', 'state 1'),
  file('.shared/workflows/checks/errors/schedule.json', 'schedule'),
  file('.shared/workflows/checks/errors/runs/run-1.json', 'run 1'),
  file('.shared/workflows/checks/latency/state-2.txt', 'state 2'),
  file('@frames/services/index.frame.json', 'frame'),
  file('.local/notes.md', 'notes'),
];

const STATE = areaScope(DEFAULT_FILE_STORE_AREAS, WORKFLOW_STATE_AREA);

describe('LayeredWorkingDirectory over a working-directory layer', () => {
  let lifetime: AbortController;

  beforeEach(() => {
    lifetime = new AbortController();
  });
  afterEach(() => lifetime.abort());

  it('lists the same files with the layer scope narrowed', async () => {
    const scopes: Record<string, FileScope> = {
      everything: ALL_FILES,
      'frames and local': {
        patterns: ['@frames/**', '.local/**'],
        exclude: ['**/.shared/**'],
      },
      'one workflow': { patterns: ['.shared/workflows/checks/errors/**'], exclude: [] },
      'one state file': {
        patterns: ['.shared/workflows/checks/latency/state-2.txt'],
        exclude: [],
      },
    };
    const inState = createPathMatcher(STATE);
    const results = await Promise.all(
      Object.entries(scopes).map(async ([name, scope]) => {
        const directory = new RecordingDirectory(AREA_FILES);
        const wd = new LayeredWorkingDirectory({
          layers: [new WorkingDirectoryLayer({ id: 'state', directory, scope: STATE })],
          scope,
          contents: null,
          onRefreshError: (error) => {
            throw error;
          },
          signal: lifetime.signal,
        });
        const { next } = await wd.refresh(lifetime.signal);
        const inScope = createPathMatcher(scope);
        const selected = AREA_FILES.filter(
          (candidate) => inScope(candidate.path) && inState(candidate.path),
        );
        expect(serializeTree(next), name).toEqual(
          Object.fromEntries(
            selected.map((candidate) => [candidate.path, `state:${candidate.hash}`]),
          ),
        );
        return [
          name,
          { finds: directory.finds, listed: selected.map((candidate) => candidate.path) },
        ] as const;
      }),
    );
    expect(Object.fromEntries(results)).toEqual({
      everything: {
        finds: [{ patterns: [WORKFLOW_STATE_AREA.pattern], exclude: STATE.exclude }],
        listed: [
          '.shared/workflows/checks/errors/state-1.txt',
          '.shared/workflows/checks/latency/state-2.txt',
        ],
      },
      'frames and local': { finds: [], listed: [] },
      'one workflow': {
        finds: [{ patterns: ['.shared/workflows/checks/errors/**'], exclude: STATE.exclude }],
        listed: ['.shared/workflows/checks/errors/state-1.txt'],
      },
      'one state file': {
        finds: [
          { patterns: ['.shared/workflows/checks/latency/state-2.txt'], exclude: STATE.exclude },
        ],
        listed: ['.shared/workflows/checks/latency/state-2.txt'],
      },
    });
  });
});
