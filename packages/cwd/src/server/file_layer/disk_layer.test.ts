import { mkdir, mkdtemp, readFile, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FILES } from '../../shared/file_layer/file_layer.ts';
import { serializeListing } from '../../shared/file_layer/testing/serialize_listing.ts';
import {
  FileNotFoundError,
  SymbolicLinkPathError,
  UnservedPathError,
} from '../../shared/file_system/file_errors.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import type { PathChangeSource } from '../../shared/file_layer/path_change_source.ts';
import { DiskLayer } from './disk_layer.ts';
import { TRACKED_PATHS_FILE, TrackedPaths } from './tracked_paths.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('pages/index.page.json', 'page');
const NOTES = file('notes.local.md', 'notes');

/** A change source the test fires by hand. */
class ManualChanges implements PathChangeSource {
  readonly listeners = new Set<(paths: readonly string[]) => void>();
  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  fire(path: string): void {
    this.listeners.forEach((listener) => listener([path]));
  }
}

describe('DiskLayer', () => {
  let cwd: string;
  let lifetime: AbortController;

  beforeEach(async () => {
    lifetime = new AbortController();
    cwd = await mkdtemp(join(tmpdir(), 'noemata-disk-layer-'));
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(cwd, { force: true, recursive: true });
  });

  async function put(path: string, contents: string): Promise<void> {
    await mkdir(join(cwd, path, '..'), { recursive: true });
    await writeFile(join(cwd, path), contents);
  }

  function unwatched(ignore: (path: string) => boolean = () => false): DiskLayer {
    return new DiskLayer({ cwd, changes: null, ignore, signal: lifetime.signal });
  }

  it('lists files in scope and skips state, shared, env, and ignored paths', async () => {
    await Promise.all([
      put(PAGE.path, 'page'),
      put(NOTES.path, 'notes'),
      put('.data/instance.json', '{}'),
      put('.shared/workflows/a/b/state.json', '{}'),
      put('.env', 'NOEMATA_ENCRYPTION_SERVER_KEY=secret'),
      put('pages/.env.production', 'NOEMATA_CH_PASSWORD=secret'),
      put('config/server/server.yml', 'port: 1'),
      put('noemata.json', '{}'),
    ]);
    const layer = unwatched((path) => path === 'config' || path === 'noemata.json');
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [NOTES.path]: NOTES.hash,
      [PAGE.path]: PAGE.hash,
    });
    expect(
      serializeListing(
        await layer.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal),
      ),
    ).toEqual({ [PAGE.path]: PAGE.hash });
  });

  it('lists the changes over the tracked bases at a tracked revision, and every file with listAll', async () => {
    const edited = file('pages/edited.page.json', 'edited');
    await Promise.all([
      put(PAGE.path, 'page'),
      put(edited.path, 'edited'),
      put(NOTES.path, 'notes'),
    ]);
    await new TrackedPaths(cwd).write({
      revision: 'r1',
      paths: new Map([
        [PAGE.path, PAGE.hash],
        [edited.path, 'published-hash'],
        ['removed.json', 'published-hash'],
        ['.data/ignored.json', 'published-hash'],
      ]),
    });
    const layer = unwatched();
    // The unchanged page is not a change. The edited page, the untracked notes, and the
    // tracked path that is absent on disk are.
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [edited.path]: edited.hash,
      [NOTES.path]: NOTES.hash,
      'removed.json': 'deleted',
    });
    expect(
      serializeListing(
        await layer.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal),
      ),
    ).toEqual({ [edited.path]: edited.hash });
    expect(
      serializeListing({
        tree: await layer.listAll(ALL_FILES, lifetime.signal),
        token: '',
      }),
    ).toEqual({
      [edited.path]: edited.hash,
      [NOTES.path]: NOTES.hash,
      [PAGE.path]: PAGE.hash,
    });
  });

  it('lists every file and the tombstones without a tracked revision', async () => {
    await put(PAGE.path, 'page');
    await new TrackedPaths(cwd).write({
      revision: null,
      paths: new Map([
        [PAGE.path, PAGE.hash],
        ['removed.json', 'published-hash'],
      ]),
    });
    // No revision has the unchanged page, so a reader without the deployment layer needs it.
    expect(serializeListing(await unwatched().list(ALL_FILES, null, lifetime.signal))).toEqual({
      [PAGE.path]: PAGE.hash,
      'removed.json': 'deleted',
    });
  });

  it.each(['not json', '{}', '{"version":3,"paths":{"removed.json":{"contentHash":"x"}}}'])(
    'lists no tombstone from a tracked-paths file it cannot trust: %s',
    async (contents) => {
      await put(PAGE.path, 'page');
      await put(TRACKED_PATHS_FILE, contents);
      expect(serializeListing(await unwatched().list(ALL_FILES, null, lifetime.signal))).toEqual({
        [PAGE.path]: PAGE.hash,
      });
    },
  );

  it('reads a version 1 tracked-paths file as a checkout without a tracked revision', async () => {
    await put(
      TRACKED_PATHS_FILE,
      JSON.stringify({ version: 1, paths: { [PAGE.path]: { contentHash: PAGE.hash } } }),
    );
    expect(await new TrackedPaths(cwd).read()).toEqual({
      revision: null,
      paths: new Map([[PAGE.path, PAGE.hash]]),
    });
    expect(await unwatched().revision(lifetime.signal)).toBeNull();
  });

  it('records the revision a settlement names, or moves it only from the expected revision', async () => {
    const layer = unwatched();
    await layer.settle({ published: [PAGE], deleted: [], revision: { at: 'r1' } }, lifetime.signal);
    const at = await layer.revision(lifetime.signal);
    await layer.settle(
      { published: [], deleted: [], revision: { moved: { from: 'r1', to: 'r2' } } },
      lifetime.signal,
    );
    const moved = await layer.revision(lifetime.signal);
    // The checkout is at r2, not r3, so no single revision has its unchanged files afterwards.
    await layer.settle(
      { published: [NOTES], deleted: [], revision: { moved: { from: 'r3', to: 'r4' } } },
      lifetime.signal,
    );
    expect({
      at,
      moved,
      revision: await layer.revision(lifetime.signal),
      file: JSON.parse(await readFile(join(cwd, TRACKED_PATHS_FILE), 'utf8')),
    }).toEqual({
      at: 'r1',
      moved: 'r2',
      revision: null,
      file: {
        version: 2,
        revision: null,
        paths: {
          [NOTES.path]: { contentHash: NOTES.hash },
          [PAGE.path]: { contentHash: PAGE.hash },
        },
      },
    });
  });

  it('writes files and tracks deletions of paths absent from disk', async () => {
    const layer = unwatched();
    await layer.apply(
      [{ write: PAGE }, { write: NOTES }, { delete: { path: 'published.json' } }],
      lifetime.signal,
    );
    await layer.apply([{ delete: { path: NOTES.path } }], lifetime.signal);
    expect(await readFile(join(cwd, PAGE.path), 'utf8')).toBe('page');
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [NOTES.path]: 'deleted',
      [PAGE.path]: PAGE.hash,
      'published.json': 'deleted',
    });
    expect(JSON.parse(await readFile(join(cwd, TRACKED_PATHS_FILE), 'utf8'))).toEqual({
      version: 2,
      revision: null,
      paths: {
        [NOTES.path]: { contentHash: null },
        'published.json': { contentHash: null },
      },
    });
    await layer.apply([{ write: NOTES }], lifetime.signal);
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toMatchObject({
      [NOTES.path]: NOTES.hash,
    });
  });

  it('keeps the recorded hash of a tracked path that is deleted through the layer', async () => {
    await put(PAGE.path, 'page');
    await new TrackedPaths(cwd).write({ revision: null, paths: new Map([[PAGE.path, PAGE.hash]]) });
    await unwatched().apply([{ delete: { path: PAGE.path } }], lifetime.signal);
    expect((await new TrackedPaths(cwd).read()).paths).toEqual(new Map([[PAGE.path, PAGE.hash]]));
  });

  it("records a change's base only when the path has no existing base", async () => {
    await put('kept.json', 'kept');
    await new TrackedPaths(cwd).write({
      revision: null,
      paths: new Map([
        ['kept.json', 'kept-base'],
        ['unknown.json', null],
      ]),
    });
    const layer = unwatched();
    await layer.apply(
      [
        { write: file(PAGE.path, 'page'), base: 'published-page' },
        // A write with a `null` base is not tracked, because the deployment has no file
        // at the path.
        { write: file(NOTES.path, 'notes'), base: null },
        { delete: { path: 'removed.json' }, base: 'published-removed' },
        { write: file('kept.json', 'kept again'), base: 'not-recorded' },
      ],
      lifetime.signal,
    );
    const tracked = {
      'kept.json': 'kept-base',
      [PAGE.path]: 'published-page',
      'removed.json': 'published-removed',
    };
    expect(Object.fromEntries((await new TrackedPaths(cwd).read()).paths)).toEqual({
      ...tracked,
      'unknown.json': null,
    });
    // `bases` does not include `unknown.json`, which is tracked as a deletion without a
    // known base.
    expect(Object.fromEntries(await layer.bases(lifetime.signal))).toEqual(tracked);
  });

  it('records `ours` bases and applies `theirs` only when the disk matches the expected hash', async () => {
    const layer = unwatched();
    const theirs = file(PAGE.path, 'theirs');
    await Promise.all([put(PAGE.path, 'mine'), put('pages/kept.page.json', 'kept')]);
    await new TrackedPaths(cwd).write({
      revision: 'r1',
      paths: new Map([
        [PAGE.path, PAGE.hash],
        ['pages/kept.page.json', 'old'],
        ['pages/gone.page.json', PAGE.hash],
      ]),
    });
    const results = await layer.resolve(
      [
        { theirs: { path: PAGE.path, file: theirs, expected: file('', 'mine').hash } },
        { ours: { path: 'pages/kept.page.json', base: null } },
        {
          theirs: {
            path: 'pages/new.page.json',
            file: file('pages/new.page.json', 'new'),
            expected: null,
          },
        },
        // The file is absent from disk, which does not match the `expected` hash.
        { theirs: { path: 'pages/gone.page.json', file: null, expected: PAGE.hash } },
      ],
      'r1',
      lifetime.signal,
    );
    expect(results.map((result) => ('error' in result ? result.error.name : 'success'))).toEqual([
      'success',
      'success',
      'success',
      'StaleContentError',
    ]);
    expect({
      page: await readFile(join(cwd, PAGE.path), 'utf8'),
      added: await readFile(join(cwd, 'pages/new.page.json'), 'utf8'),
      tracked: Object.fromEntries((await new TrackedPaths(cwd).read()).paths),
      revision: await layer.revision(lifetime.signal),
    }).toEqual({
      page: 'theirs',
      added: 'new',
      tracked: {
        [PAGE.path]: theirs.hash,
        'pages/gone.page.json': PAGE.hash,
        'pages/new.page.json': file('', 'new').hash,
      },
      revision: 'r1',
    });
  });

  it('records no tracked revision after resolving either side against another revision', async () => {
    await put(PAGE.path, 'mine');
    await put(NOTES.path, 'notes');
    const tracked = (revision: string) =>
      new TrackedPaths(cwd).write({
        revision,
        paths: new Map([
          [PAGE.path, 'published-page'],
          [NOTES.path, 'published-notes'],
        ]),
      });
    const layer = unwatched();
    await tracked('r1');
    await layer.resolve([{ ours: { path: NOTES.path, base: 'r1-notes' } }], 'r1', lifetime.signal);
    const atTracked = await layer.revision(lifetime.signal);
    await layer.resolve([{ ours: { path: NOTES.path, base: 'r2-notes' } }], 'r2', lifetime.signal);
    const afterOurs = await layer.revision(lifetime.signal);
    await tracked('r1');
    await layer.resolve(
      [
        {
          theirs: {
            path: PAGE.path,
            file: file(PAGE.path, 'theirs'),
            expected: file('', 'mine').hash,
          },
        },
      ],
      'r2',
      lifetime.signal,
    );
    // Each new base is r2's version and the other bases are r1's, so no single revision has them.
    expect({ atTracked, afterOurs, afterTheirs: await layer.revision(lifetime.signal) }).toEqual({
      atTracked: 'r1',
      afterOurs: null,
      afterTheirs: null,
    });
  });

  it('reads an entry by path and hash', async () => {
    await put(PAGE.path, 'page');
    const results = await unwatched().read(
      [PAGE, { path: PAGE.path, hash: 'stale' }, NOTES],
      lifetime.signal,
    );
    expect(results[0]).toEqual({ file: PAGE });
    expect(
      results.slice(1).map((result) => 'error' in result && FileNotFoundError.is(result.error)),
    ).toEqual([true, true]);
  });

  it('omits linked paths from listings and rejects reads through links', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'noemata-disk-layer-outside-'));
    try {
      await Promise.all([
        put(PAGE.path, 'page'),
        mkdir(join(outside, 'keys')).then(() => writeFile(join(outside, 'keys', 'key.md'), 'key')),
        writeFile(join(outside, 'note.md'), 'note'),
      ]);
      await Promise.all([
        symlink(join(outside, 'note.md'), join(cwd, 'note.md')),
        symlink(join(outside, 'keys'), join(cwd, 'keys')),
      ]);
      const layer = unwatched();
      const listings = await Promise.all(
        [['**/*'], ['keys/**'], ['note.md', 'keys/key.md']].map(async (patterns) =>
          serializeListing(await layer.list({ patterns, exclude: [] }, null, lifetime.signal)),
        ),
      );
      expect(listings).toEqual([{ [PAGE.path]: PAGE.hash }, {}, {}]);
      const results = await layer.read(
        [
          { path: 'note.md', hash: null },
          { path: 'keys/key.md', hash: null },
        ],
        lifetime.signal,
      );
      expect(
        results.map((result) => 'error' in result && SymbolicLinkPathError.is(result.error)),
      ).toEqual([true, true]);
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it.each(['.env', 'pages/.env.production', '.data/tls/key.pem', '.ENV', '.DATA/tls/key.pem'])(
    'rejects reads and writes of the machine-local file %s',
    async (path) => {
      await Promise.all([
        put('.env', 'NOEMATA_ENCRYPTION_SERVER_KEY=secret'),
        put('pages/.env.production', 'NOEMATA_CH_PASSWORD=secret'),
        put('.data/tls/key.pem', 'secret'),
      ]);
      const layer = unwatched();
      const [result] = await layer.read([{ path, hash: null }], lifetime.signal);
      expect(result !== undefined && 'error' in result && UnservedPathError.is(result.error)).toBe(
        true,
      );
      await expect(
        layer.apply([{ write: file(path, 'overwritten') }], lifetime.signal),
      ).rejects.toSatisfy(UnservedPathError.is);
      expect(await readFile(join(cwd, '.env'), 'utf8')).toBe(
        'NOEMATA_ENCRYPTION_SERVER_KEY=secret',
      );
    },
  );

  it.each([
    '.git/hooks/pre-commit',
    '.claude/settings.json',
    '.mcp.json',
    '.pi/extensions/tool.ts',
    '.codex/config.toml',
    '.vscode/tasks.json',
    '.local/.git/hooks/pre-commit',
    '.GIT/config',
  ])('rejects reads and writes of the dot path %s and leaves it out of listings', async (path) => {
    await Promise.all([
      put(PAGE.path, 'page'),
      put('.git/hooks/pre-commit', '#!/bin/sh'),
      put('.git/config', '[core]'),
      put('.claude/settings.json', '{}'),
      put('.mcp.json', '{}'),
      put('.pi/extensions/tool.ts', 'export default () => {};'),
      put('.codex/config.toml', ''),
      put('.vscode/tasks.json', '{}'),
      put('.local/.git/hooks/pre-commit', '#!/bin/sh'),
    ]);
    const layer = unwatched();
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [PAGE.path]: PAGE.hash,
    });
    const [result] = await layer.read([{ path, hash: null }], lifetime.signal);
    expect(result !== undefined && 'error' in result && UnservedPathError.is(result.error)).toBe(
      true,
    );
    await expect(
      layer.apply([{ write: file(path, 'overwritten') }], lifetime.signal),
    ).rejects.toSatisfy(UnservedPathError.is);
    expect(await readFile(join(cwd, '.git/hooks/pre-commit'), 'utf8')).toBe('#!/bin/sh');
  });

  it('derives the token from the listing when nothing announces changes', async () => {
    await put(PAGE.path, 'page');
    const layer = unwatched();
    const first = await layer.list(ALL_FILES, null, lifetime.signal);
    if (first === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect(await layer.list(ALL_FILES, first.token, lifetime.signal)).toBe('unchanged');
    await unlink(join(cwd, PAGE.path));
    expect(serializeListing(await layer.list(ALL_FILES, first.token, lifetime.signal))).toEqual({});
  });

  it('hashes a file again only when its modification time or size changed', async () => {
    await put(PAGE.path, 'page');
    const layer = unwatched();
    await layer.list(ALL_FILES, null, lifetime.signal);
    const stamp = new Date('2026-01-01T00:00:00Z');
    await utimes(join(cwd, PAGE.path), stamp, stamp);
    await layer.list(ALL_FILES, null, lifetime.signal);
    // Same size and a restored modification time: the cached hash is served for different contents.
    await writeFile(join(cwd, PAGE.path), 'PAGE');
    await utimes(join(cwd, PAGE.path), stamp, stamp);
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [PAGE.path]: PAGE.hash,
    });
    await writeFile(join(cwd, PAGE.path), 'longer page');
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [PAGE.path]: file(PAGE.path, 'longer page').hash,
    });
  });

  it('answers unchanged without reading the disk until a change is announced', async () => {
    await put(PAGE.path, 'page');
    const changes = new ManualChanges();
    const layer = new DiskLayer({ cwd, changes, ignore: () => false, signal: lifetime.signal });
    const listener = vi.fn();
    layer.watch(listener);
    const first = await layer.list(ALL_FILES, null, lifetime.signal);
    if (first === 'unchanged') {
      throw new Error('expected a listing');
    }
    await put(NOTES.path, 'notes');
    expect(await layer.list(ALL_FILES, first.token, lifetime.signal)).toBe('unchanged');
    changes.fire('.data/tracked.json');
    expect(listener).not.toHaveBeenCalled();
    changes.fire(NOTES.path);
    expect(listener).toHaveBeenCalledOnce();
    expect(serializeListing(await layer.list(ALL_FILES, first.token, lifetime.signal))).toEqual({
      [NOTES.path]: NOTES.hash,
      [PAGE.path]: PAGE.hash,
    });
    await layer.apply([{ delete: { path: NOTES.path } }], lifetime.signal);
    expect(listener).toHaveBeenCalledTimes(2);
    lifetime.abort();
    expect(changes.listeners.size).toBe(0);
  });

  it('lists again for a token of a layer of an earlier process', async () => {
    await put(PAGE.path, 'page');
    const changes = new ManualChanges();
    const earlier = new DiskLayer({ cwd, changes, ignore: () => false, signal: lifetime.signal });
    const first = await earlier.list(ALL_FILES, null, lifetime.signal);
    if (first === 'unchanged') {
      throw new Error('expected a listing');
    }
    // The files change while no layer watches, as they do while a server is stopped.
    await put(NOTES.path, 'notes');
    const restarted = new DiskLayer({ cwd, changes, ignore: () => false, signal: lifetime.signal });
    expect(serializeListing(await restarted.list(ALL_FILES, first.token, lifetime.signal))).toEqual(
      {
        [NOTES.path]: NOTES.hash,
        [PAGE.path]: PAGE.hash,
      },
    );
  });
});
