import { describe, expect, it } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import {
  createMockDBEngine,
  emptyMetadata,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { checkViewTables } from './check_view_tables.ts';

/** Nothing cancels a test: the test's own lifetime is the bound. */
const signal = new AbortController().signal;

async function frameStoreWith(id: string, definition: FrameDefinition): Promise<FrameStore> {
  return await createMemoryFrameStore({ [`@frames/${id}.frame.json`]: definition });
}

const twoTableFrame: FrameDefinition = {
  view: {
    tables: {
      logs: { table: { from: 'otel_logs' } },
      traces: { table: { from: 'otel_traces' } },
    },
  },
};

/** A mock engine whose table check rejects for the named tables. */
function engineFailingOn(failing: Record<string, string>): DBEngine {
  return createMockDBEngine({
    metadata: () => ({
      ...emptyMetadata(),
      check: async (table: string) => {
        const message = failing[table];
        if (message !== undefined) {
          throw new Error(message);
        }
      },
    }),
  });
}

describe('checkViewTables', () => {
  it('reports nothing when every view table resolves', async () => {
    expect(
      await checkViewTables({
        frameStore: await frameStoreWith('demo', twoTableFrame),
        dbEngine: engineFailingOn({}),
        routeId: 'demo',
        params: {},
        signal,
      }),
    ).toEqual([]);
  });

  it('names each table that does not resolve, and why', async () => {
    expect(
      await checkViewTables({
        frameStore: await frameStoreWith('demo', twoTableFrame),
        dbEngine: engineFailingOn({
          logs: 'Unknown expression or function identifier `ScopeName`',
          traces: 'Table default.nope does not exist',
        }),
        routeId: 'demo',
        params: {},
        signal,
      }),
    ).toEqual([
      { table: 'logs', message: 'Unknown expression or function identifier `ScopeName`' },
      { table: 'traces', message: 'Table default.nope does not exist' },
    ]);
  });

  it('reports the broken table without being masked by the working one', async () => {
    // A frame renders fine over a half-broken view: queries that don't touch
    // the broken table succeed, which is why nothing else reports this.
    expect(
      await checkViewTables({
        frameStore: await frameStoreWith('demo', twoTableFrame),
        dbEngine: engineFailingOn({ traces: 'boom' }),
        routeId: 'demo',
        params: {},
        signal,
      }),
    ).toEqual([{ table: 'traces', message: 'boom' }]);
  });

  it("hands the run's map to every check, which dedupes by the statement it sends", async () => {
    const maps: Array<Map<string, Promise<void>> | undefined> = [];
    const engine = createMockDBEngine({
      metadata: () => ({
        ...emptyMetadata(),
        check: async (_table: string, options: { checks?: Map<string, Promise<void>> }) => {
          maps.push(options.checks);
        },
      }),
    });
    const frameStore = await createMemoryFrameStore({
      '@frames/a.frame.json': twoTableFrame,
      '@frames/b.frame.json': twoTableFrame,
    });
    const checked = new Map<string, Promise<void>>();
    for (const routeId of ['a', 'b']) {
      expect(
        await checkViewTables({
          frameStore,
          dbEngine: engine,
          routeId,
          params: {},
          signal,
          checked,
        }),
      ).toEqual([]);
    }
    expect(maps).toEqual([checked, checked, checked, checked]);
  });

  it('reports nothing for a view with no tables of its own', async () => {
    expect(
      await checkViewTables({
        frameStore: await frameStoreWith('empty', {
          view: { tables: {} },
        }),
        dbEngine: engineFailingOn({}),
        routeId: 'empty',
        params: {},
        signal,
      }),
    ).toEqual([]);
  });
});
