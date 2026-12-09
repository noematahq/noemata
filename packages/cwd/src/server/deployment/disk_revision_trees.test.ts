import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DeploymentContentMismatchError,
  InvalidRevisionTreeNameError,
} from '../../shared/deployment/deployment_errors.ts';
import { ALL_FILES } from '../../shared/file_layer/file_layer.ts';
import { FileNotFoundError } from '../../shared/file_system/file_errors.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { DiskRevisionTrees } from './disk_revision_trees.ts';

const text = (path: string, string: string) => withHash({ path, contents: { string } });
const entry = ({ path, hash }: { path: string; hash: string }) => ({ path, hash });

describe('DiskRevisionTrees', () => {
  let directory: string;
  let lifetime: AbortController;
  let trees: DiskRevisionTrees;

  beforeEach(async () => {
    lifetime = new AbortController();
    directory = await mkdtemp(join(tmpdir(), 'noemata-revision-trees-'));
    trees = new DiskRevisionTrees({ directory });
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(directory, { force: true, recursive: true });
  });

  it('stores shared contents once and lists each revision by scope', async () => {
    const page = text('pages/index.page.json', 'one');
    const query = text('queries/errors.sql', 'SELECT 1');
    const copy = text('queries/copy.sql', 'SELECT 1');
    const binary = withHash({
      path: 'data/points.bin',
      contents: { binary: new Uint8Array([0, 255, 7]) },
    });
    await trees.write(
      'first',
      [page, query, binary].map(entry),
      [page, query, binary],
      lifetime.signal,
    );
    const edited = text(page.path, 'two');
    await trees.write('second', [edited, query, copy].map(entry), [edited], lifetime.signal);
    // Repeating a write leaves the same state.
    await trees.write('second', [edited, query, copy].map(entry), [edited], lifetime.signal);

    expect((await readdir(join(directory, 'blobs'))).sort()).toEqual(
      [page.hash, query.hash, binary.hash, edited.hash].sort(),
    );
    expect([...(await trees.list('first', ALL_FILES, lifetime.signal)).entries.keys()]).toEqual([
      binary.path,
      page.path,
      query.path,
    ]);
    expect(
      await trees.list('second', { patterns: ['queries/**'], exclude: [] }, lifetime.signal),
    ).toEqual({ entries: new Map([copy, query].map((file) => [file.path, entry(file)])) });
    expect(await trees.read([page, edited, copy, binary].map(entry), lifetime.signal)).toEqual([
      { file: page },
      { file: edited },
      { file: copy },
      { file: binary },
    ]);
  });

  it('refuses a tree that names contents no revision stored', async () => {
    const page = text('page.json', 'one');
    await expect(trees.write('first', [entry(page)], [], lifetime.signal)).rejects.toSatisfy(
      DeploymentContentMismatchError.is,
    );
    await expect(trees.list('first', ALL_FILES, lifetime.signal)).rejects.toSatisfy(
      FileNotFoundError.is,
    );
  });

  it('reports absent contents per entry and rejects names with a path separator', async () => {
    const [result] = await trees.read([{ path: 'page.json', hash: 'abc' }], lifetime.signal);
    expect('error' in result! && FileNotFoundError.is(result.error)).toBe(true);
    await expect(trees.list('../head', ALL_FILES, lifetime.signal)).rejects.toSatisfy(
      InvalidRevisionTreeNameError.is,
    );
  });
});
