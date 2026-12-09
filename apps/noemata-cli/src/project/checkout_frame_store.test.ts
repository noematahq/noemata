import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { openCheckoutFrameStore } from './checkout_frame_store.ts';

let dir: string;
let lifetime: AbortController;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-checkout-frame-store-'));
  lifetime = new AbortController();
});
afterEach(async () => {
  lifetime.abort();
  await rm(dir, { force: true, recursive: true });
});

async function put(path: string, contents: string): Promise<void> {
  await mkdir(join(dir, path, '..'), { recursive: true });
  await writeFile(join(dir, path), contents);
}

it('reads the frames directory and leaves out workflow state and project configuration', async () => {
  await Promise.all([
    put('@frames/demo/index.frame.json', '{}'),
    put('@frames/demo/.shared/workflows/a/b/state.json', '{}'),
    put('noemata.json', '{}'),
    put('config/server/server.yml', 'port: 1'),
    put('.data/tracked.json', '{}'),
  ]);
  const store = await openCheckoutFrameStore(
    { dir, signal: lifetime.signal },
    { dialect: TEST_VIEW_DIALECT, credentials: null, planner: null },
  );
  expect([...store.getFrameTree().entries.keys()]).toEqual(['@frames/demo/index.frame.json']);
  await expect(store.read('noemata.json')).rejects.toThrow();
});

it('reads a supplied file in place of the file on disk, and supplied overlay text', async () => {
  await put('@frames/demo/index.frame.json', '{"view":{"tables":{}}}');
  await put('@frames/demo/index.page.json', '{"title":"Disk page"}');
  const store = await openCheckoutFrameStore(
    {
      dir,
      files: [
        withHash({
          path: '@frames/demo/index.page.json',
          contents: { string: '{"title":"Supplied page"}' },
        }),
      ],
      signal: lifetime.signal,
    },
    {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
      overlays: {
        injected: new Map([['@frames/demo/index.page.overrides.json', '{"title":"Overlay"}']]),
      },
    },
  );
  const read = async (path: string) => textContents(await store.read(path));
  expect({
    page: await read('@frames/demo/index.page.json'),
    frame: await read('@frames/demo/index.frame.json'),
    title: (await store.resolveView('demo')).title,
  }).toEqual({
    page: '{"title":"Supplied page"}',
    frame: '{"view":{"tables":{}}}',
    title: 'Overlay',
  });
});

it('reads the deployment settings file on disk', async () => {
  const settings: DeploymentSettings = {
    db: { clickhouse: { cluster: 'replicas' } },
    collect: { schema: { owner: 'noemata' } },
    integrations: { clickhouse: { compatibility: '26.6' } },
  };
  await put('@frames/demo/index.frame.json', '{"view":{"tables":{}}}');
  await put('.settings.json', JSON.stringify(settings));
  const store = await openCheckoutFrameStore(
    { dir, signal: lifetime.signal },
    { dialect: TEST_VIEW_DIALECT, credentials: null, planner: null },
  );
  expect({
    settings: await store.deploymentSettings(),
    routeSettings: (await store.getRouteInvocation('demo')).parameterized.settings,
  }).toEqual({ settings, routeSettings: settings });
});
