import fs, { mkdtemp, mkdir, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { resolveAffectedTargets } from '@noemata/frames/shared/store/frame_dependency_graph.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { openCheckoutFrameStore } from '../project/checkout_frame_store.ts';
import { checkoutDraft } from '../checkout/checkout_draft.ts';
import { changedDraftPaths } from './changed_draft_paths.ts';

let dir: string;
let lifetime: AbortController;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-changed-draft-'));
  lifetime = new AbortController();
  await mkdir(join(dir, '@frames'));
});
afterEach(async () => {
  lifetime.abort();
  await rm(dir, { recursive: true, force: true });
});

it('selects additions, edits, and deletions and excludes unchanged and reserved files', async () => {
  const files = ['unchanged', 'edited', 'deleted'].map((name) =>
    withHash({
      path: `@frames/${name}.frame.json`,
      contents: { string: '{"view":{"tables":{}}}' },
    }),
  );
  const draft = checkoutDraft(dir, lifetime.signal);
  await draft.apply(
    files.map((file) => ({ write: file })),
    lifetime.signal,
  );
  const listing = await draft.list(draft.serves, null, lifetime.signal);
  if (listing === 'unchanged') {
    throw new Error('Expected the initial draft listing.');
  }
  await draft.settle(
    {
      published: [...listing.tree.entries.values()].filter((entry) => 'hash' in entry),
      deleted: [],
      revision: { at: null },
    },
    lifetime.signal,
  );
  expect(await changedDraftPaths(dir, lifetime.signal)).toEqual([]);
  await Promise.all([
    writeFile(join(dir, '@frames/edited.frame.json'), '{"view":{"tables":{}},"title":"Edited"}'),
    unlink(join(dir, '@frames/deleted.frame.json')),
    writeFile(join(dir, '@frames/added.frame.json'), '{}'),
    writeFile(join(dir, 'noemata.json'), '{}'),
  ]);
  expect(await changedDraftPaths(dir, lifetime.signal)).toEqual([
    '@frames/added.frame.json',
    '@frames/deleted.frame.json',
    '@frames/edited.frame.json',
  ]);
});

it('treats untracked files as additions before the first publication', async () => {
  await writeFile(join(dir, '@frames/new.frame.json'), '{}');
  expect(await changedDraftPaths(dir, lifetime.signal)).toEqual(['@frames/new.frame.json']);
});

it('uses a deleted draft template to select its surviving dependents', async () => {
  const draft = checkoutDraft(dir, lifetime.signal);
  const files = [
    withHash({
      path: '@frames/buttons.templates.json',
      contents: { string: JSON.stringify({ templates: { primary: { '@block/fragment': null } } }) },
    }),
    withHash({
      path: '@frames/dash.frame.json',
      contents: {
        string: JSON.stringify({
          view: { tables: {} },
          page: { '@block/use': '@frames/buttons.templates.json#primary' },
        }),
      },
    }),
  ];
  await draft.apply(
    files.map((file) => ({ write: file })),
    lifetime.signal,
  );
  await draft.settle({ published: files, deleted: [], revision: { at: null } }, lifetime.signal);
  await unlink(join(dir, '@frames/buttons.templates.json'));
  const changed = await changedDraftPaths(dir, lifetime.signal);
  const store = await openCheckoutFrameStore(
    { dir, signal: lifetime.signal },
    { dialect: TEST_VIEW_DIALECT, credentials: null, planner: null },
  );
  const { paths } = await resolveAffectedTargets(store, changed);
  expect({ changed, affected: [...paths].sort() }).toEqual({
    changed: ['@frames/buttons.templates.json'],
    affected: ['@frames/dash.frame.json'],
  });
});

it('does not traverse unrelated project files when detecting draft changes', async () => {
  await Promise.all([
    mkdir(join(dir, 'node_modules')),
    mkdir(join(dir, '.git')),
    writeFile(join(dir, '@frames/new.frame.json'), '{}'),
    writeFile(join(dir, 'README.md'), 'Project notes'),
  ]);
  await Promise.all([
    writeFile(join(dir, 'node_modules/dependency.json'), '{}'),
    writeFile(join(dir, '.git/object'), 'Git object'),
  ]);
  const readdir = vi.spyOn(fs, 'readdir');
  try {
    expect(await changedDraftPaths(dir, lifetime.signal)).toEqual(['@frames/new.frame.json']);
    expect(readdir.mock.calls.map(([path]) => path.toString()).sort()).toEqual([
      join(dir, '@frames'),
    ]);
  } finally {
    readdir.mockRestore();
  }
});
