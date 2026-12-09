import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { FileNotFoundError, StaleContentError, withHash } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import {
  createEditorWorkingDirectory,
  type EditorWorkingDirectory,
} from './editor_working_directory.ts';
import { UnsupportedEditorOperationError } from './editor_working_directory_errors.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('@frames/index.page.json', 'published');
const NOTEBOOK = file('.local/notebooks/a/index.md', '# A');

let lifetime: AbortController;
let published: MemoryLayer;
let draft: MemoryLayer;
let files: EditorWorkingDirectory;

beforeEach(() => {
  lifetime = new AbortController();
  published = new MemoryLayer({ id: 'published', files: [PAGE] });
  draft = new MemoryLayer({ id: 'draft', files: [NOTEBOOK] });
  files = createEditorWorkingDirectory(
    new LayeredWorkingDirectory({
      layers: [draft, published],
      scope: { patterns: ['**/*'], exclude: [] },
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    }),
    lifetime.signal,
  );
});
afterEach(() => lifetime.abort());

it('reads, lists, and tests existence against a refreshed snapshot', async () => {
  // Nothing refreshed the working directory before these calls.
  expect(await files.read({ path: PAGE.path })).toEqual(PAGE);
  expect(await files.exists({ path: NOTEBOOK.path })).toEqual({
    path: NOTEBOOK.path,
    exists: true,
  });
  expect(await files.exists({ path: 'absent.md' })).toEqual({ path: 'absent.md', exists: false });
  expect((await files.find({ patterns: ['.local/**'] })).items).toEqual([
    { entry: { path: NOTEBOOK.path, hash: NOTEBOOK.hash } },
  ]);
  await expect(files.read({ path: 'absent.md' })).rejects.toSatisfy(FileNotFoundError.is);
});

it('reads and tests existence of a path the working directory does not list', async () => {
  const narrow = createEditorWorkingDirectory(
    new LayeredWorkingDirectory({
      layers: [draft, published],
      scope: { patterns: ['.local/**'], exclude: [] },
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    }),
    lifetime.signal,
  );
  expect(await narrow.read({ path: PAGE.path })).toEqual(PAGE);
  expect(await narrow.exists({ path: PAGE.path })).toEqual({ path: PAGE.path, exists: true });
  expect((await narrow.find({ patterns: ['**/*.json'] })).items).toEqual([]);
});

it('writes to the draft with the condition checked against every layer', async () => {
  const edited = file(PAGE.path, 'edited');
  expect(await files.write({ ...edited, condition: { ifMatch: PAGE.hash } })).toEqual({
    path: PAGE.path,
    hash: edited.hash,
  });
  expect(await files.read({ path: PAGE.path })).toEqual(edited);
  await expect(
    files.write({ ...file(PAGE.path, 'late'), condition: { ifMatch: PAGE.hash } }),
  ).rejects.toSatisfy(StaleContentError.is);
});

it('runs reads and deletes of one bulk call and reports an unsupported operation per slot', async () => {
  const results = await files.bulk(
    [
      { read: { path: PAGE.path } },
      { delete: { path: NOTEBOOK.path, condition: { always: {} } } },
      { read: { path: 'absent.md' } },
      { search: { match: 'x' } },
    ],
    false,
  );
  expect(results[0]).toEqual({ success: { read: PAGE } });
  expect(results[1]).toEqual({ success: { delete: { path: NOTEBOOK.path, deleted: true } } });
  expect('error' in results[2]! && FileNotFoundError.is(results[2].error)).toBe(true);
  expect('error' in results[3]! && UnsupportedEditorOperationError.is(results[3].error)).toBe(true);
  expect(await files.exists({ path: NOTEBOOK.path })).toEqual({
    path: NOTEBOOK.path,
    exists: false,
  });
});

it('delivers scoped changes to subscribers', async () => {
  await files.find({});
  const listener = vi.fn();
  files.subscribe({ patterns: ['.local/**'] }, listener);
  const edited = file(NOTEBOOK.path, '# B');
  await draft.apply(
    [{ write: edited }, { write: file('@frames/other.json', '{}') }],
    lifetime.signal,
  );
  await vi.waitFor(() =>
    expect(listener).toHaveBeenCalledExactlyOnceWith([
      {
        path: NOTEBOOK.path,
        prev: { path: NOTEBOOK.path, hash: NOTEBOOK.hash, layer: 'draft' },
        next: { path: NOTEBOOK.path, hash: edited.hash, layer: 'draft' },
      },
    ]),
  );
});
