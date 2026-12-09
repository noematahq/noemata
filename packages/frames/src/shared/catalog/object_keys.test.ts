import { describe, expect, it, vi } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { ALL_CATALOG_FILES } from './catalog_filter.ts';
import { listObjectKeys, objectFilePaths } from './object_keys.ts';

const HOST = '@frames/services/index.frame.json';

function host(timestamp: string): FrameDefinition {
  return { view: { tables: { logs: { table: { from: 'otel_logs', timestamp } } } } };
}

const DETECTOR: WorkflowsFileDefinition = {
  workflows: {
    detector: {
      title: 'Detector',
      enabled: true,
      schedule: { every: '1m' },
      execute: { steps: [{ '@expr/literal': 1 }] },
    },
  },
};

describe('listObjectKeys', () => {
  it('resolves the host route of a frame once for the workflows files it hosts, and not again while the store is unchanged', async () => {
    const files = await createFrameFixture({
      [HOST]: host('Timestamp'),
      ...Object.fromEntries(
        Array.from({ length: 50 }, (_, index) => [
          `@frames/services/detectors-${index}.workflows.json`,
          DETECTOR,
        ]),
      ),
    });
    const store = files.store();
    const resolveHostRoute = vi.spyOn(store, 'resolveHostRoute');
    const { signal } = new AbortController();
    /** The keys of a listing, with the number of host route records the store resolved so far. */
    const listing = async () => {
      const { workflows } = await listObjectKeys(
        store,
        ALL_CATALOG_FILES,
        null,
        ['workflows'],
        signal,
      );
      const routes = await Promise.all(resolveHostRoute.mock.results.map((result) => result.value));
      return {
        keys: workflows.entries.map((entry) => entry.key),
        errors: workflows.errors.size,
        resolved: new Set(routes).size,
      };
    };

    const first = await listing();
    const second = await listing();
    await files.write(HOST, host('TimestampTime'));
    const edited = await listing();

    expect({
      first: { keys: first.keys.length, errors: first.errors, resolved: first.resolved },
      second: { sameKeys: second.keys.join() === first.keys.join(), resolved: second.resolved },
      edited: { sameKeys: edited.keys.join() === first.keys.join(), resolved: edited.resolved },
    }).toEqual({
      first: { keys: 50, errors: 0, resolved: 1 },
      second: { sameKeys: true, resolved: 1 },
      edited: { sameKeys: false, resolved: 2 },
    });
    store.dispose();
  });
});

describe('objectFilePaths', () => {
  it('selects the files hosted by the frames that the owner imports', async () => {
    const store = (
      await createFrameFixture({
        '@frames/base/index.frame.json': host('Timestamp'),
        '@frames/base/acceleration.resources.json': {
          resources: {
            pod: { enabled: true, column: { table: 'logs', expression: "Attributes['pod']" } },
          },
        },
        '@frames/app/index.frame.json': {
          view: { imports: { base: { tables: ['logs'] } }, tables: {} },
        },
        '@frames/app/app.resources.json': { resources: {} },
        '@frames/other/index.frame.json': host('Timestamp'),
        '@frames/other/other.resources.json': { resources: {} },
      })
    ).store();
    const paths = async (scope: 'subtree' | 'imports') =>
      (
        await objectFilePaths(store, { paths: null, owner: { frameId: 'app', scope } }, [
          'resources',
        ])
      ).sort();
    expect({ subtree: await paths('subtree'), imports: await paths('imports') }).toEqual({
      subtree: ['@frames/app/app.resources.json'],
      imports: ['@frames/app/app.resources.json', '@frames/base/acceleration.resources.json'],
    });
    store.dispose();
  });
});
