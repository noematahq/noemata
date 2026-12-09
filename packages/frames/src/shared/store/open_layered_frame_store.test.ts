import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { nextNotification } from '../testing/next_store_notification.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { openFrameWorkspace, openLayeredFrameStore } from './open_layered_frame_store.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

function layer(id: string, files: Record<string, string>): MemoryLayer {
  return new MemoryLayer({
    id,
    files: Object.entries(files).map(([path, text]) =>
      withHash({ path, contents: { string: text } }),
    ),
  });
}

it('reads the first layer that holds a path and leaves out files outside the frame store scope', async () => {
  const store = await openLayeredFrameStore(
    [
      layer('draft', { '@frames/demo/index.page.json': '{"title":"Draft"}' }),
      layer('revision', {
        '@frames/demo/index.frame.json': '{"view":{"tables":{}}}',
        '@frames/demo/index.page.json': '{"title":"Revision"}',
        '@frames/demo/.shared/workflows/state.json': '{}',
      }),
    ],
    { dialect: TEST_VIEW_DIALECT, local: false, credentials: null, planner: null },
    null,
    lifetime.signal,
  );
  expect({
    paths: [...store.getFrameTree().entries.keys()].sort(),
    page: textContents(await store.read('@frames/demo/index.page.json')),
  }).toEqual({
    paths: ['@frames/demo/index.frame.json', '@frames/demo/index.page.json'],
    page: '{"title":"Draft"}',
  });
});

const WORKFLOWS = '@frames/demo/checks.workflows.json';
const PAGE = '@frames/demo/index.page.json';

/** Opens a store whose planner reports the workflows file as added while the draft holds it. */
async function openPlannedStore(draft: MemoryLayer, revision: MemoryLayer) {
  const planned: string[] = [];
  const { store, directory } = await openFrameWorkspace(
    [draft, revision],
    {
      dialect: TEST_VIEW_DIALECT,
      local: false,
      credentials: null,
      planner: {
        plan: async (_kind, _filter, signal) => {
          const [held] = await draft.read([{ path: WORKFLOWS, hash: null }], signal);
          const change = held !== undefined && 'file' in held ? 'added' : null;
          planned.push(change ?? 'none');
          return {
            changes: new Map(change === null ? [] : [[WORKFLOWS, change]]),
            errors: [],
          };
        },
      },
    },
    null,
    lifetime.signal,
  );
  const plan = async () =>
    Object.fromEntries(
      (await store.planChanges('workflows', ALL_CATALOG_FILES, lifetime.signal)).changes,
    );
  const refresh = () => directory.refresh(lifetime.signal);
  return { store, plan, planned, refresh };
}

it('plans again after a publication moves draft files into the served revision', async () => {
  const workflows = withHash({ path: WORKFLOWS, contents: { string: '{"workflows":{}}' } });
  const draft = new MemoryLayer({ id: 'draft', files: [workflows] });
  const revision = layer('revision', { '@frames/demo/index.frame.json': '{"view":{"tables":{}}}' });
  const { store, plan, planned, refresh } = await openPlannedStore(draft, revision);
  const before = await plan();
  const notified = nextNotification(store);
  await revision.apply([{ write: workflows }], lifetime.signal);
  draft.discard([WORKFLOWS]);
  await refresh();
  await notified;
  expect({ before, after: await plan(), planned }).toEqual({
    before: { [WORKFLOWS]: 'added' },
    after: {},
    planned: ['added', 'none'],
  });
});

it('plans again when the served revision changes a file the draft overrides', async () => {
  const draft = layer('draft', { [PAGE]: '{"title":"Draft"}' });
  const revision = layer('revision', {
    '@frames/demo/index.frame.json': '{"view":{"tables":{}}}',
    [PAGE]: '{"title":"Served"}',
  });
  const { plan, planned, refresh } = await openPlannedStore(draft, revision);
  await plan();
  await revision.apply(
    [{ write: withHash({ path: PAGE, contents: { string: '{"title":"Published"}' } }) }],
    lifetime.signal,
  );
  await refresh();
  await plan();
  expect(planned).toEqual(['none', 'none']);
});
