import { describe, expect, it } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createMockCommandRunner } from '@noemata/frames/shared/commands/testing/mock_command_runner.ts';
import { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { createBlockCompletionSource, leasedFrameMetadata } from './block_completion_source.ts';

const FRAME = '@frames/services/index.frame.json';

function frame(table: string): FrameDefinition {
  return { view: { tables: { [table]: { table: {} } } } };
}

const WATERFALL = {
  '@block/waterfall': { from: 'spans', x1: 'min(Start)', x2: 'max(End)', y: 'Name' },
};

/** A promise with the function that resolves it. The browser build targets no `Promise.withResolvers`. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * A render host over one frame whose view lookups hold a completion until
 * `gate` opens and then read the view instance, as the lookups of an engine
 * compile against it. `fail` makes the lookup reject after the gate.
 */
async function setup(fail: boolean) {
  const files = await createFrameFixture({ [FRAME]: frame('spans') });
  const store = files.store();
  const empty = createMockDBEngine();
  const started = deferred<ViewInstanceNode>();
  const gate = deferred<void>();
  const read: string[][] = [];
  const engine = createMockDBEngine({
    metadata: (instance) => ({
      ...empty.metadata(instance),
      complete: async (request) => {
        started.resolve(instance);
        await gate.promise;
        read.push([...instance.lowered.relations.keys()]);
        if (fail) {
          throw new Error('The lookup failed.');
        }
        return { suggestions: [], range: { start: request.cursor, end: request.cursor } };
      },
    }),
  });
  const host = new PageRenderHost(store, engine, createMockCommandRunner());
  const source = createBlockCompletionSource(() => leasedFrameMetadata(host, 'services'));
  const { signal } = new AbortController();
  const complete = () =>
    source({ path: ['@block/waterfall', 'x1'], value: WATERFALL, text: '', cursor: 0, signal });
  return { files, store, host, started, gate, read, complete };
}

describe('createBlockCompletionSource', () => {
  it('holds the lease on the view of a frame until the completion has settled', async () => {
    const { files, store, host, started, gate, read, complete } = await setup(false);

    const completing = complete();
    const instance = await started.promise;
    // An update retires the route of the frame while the lookup is in flight.
    await files.write(FRAME, frame('traces'));
    const inFlight = instance.disposed;
    gate.resolve(undefined);
    const result = await completing;

    expect({ inFlight, read, items: result?.items, settled: instance.disposed }).toEqual({
      inFlight: false,
      read: [['spans']],
      items: [],
      settled: true,
    });
    host[Symbol.dispose]();
    store.dispose();
  });

  it('releases the lease when the lookup fails', async () => {
    const { files, store, host, started, gate, complete } = await setup(true);

    const completing = complete().then(
      () => 'completed',
      (error: Error) => error.message,
    );
    const instance = await started.promise;
    await files.write(FRAME, frame('traces'));
    gate.resolve(undefined);

    expect({ outcome: await completing, settled: instance.disposed }).toEqual({
      outcome: 'The lookup failed.',
      settled: true,
    });
    host[Symbol.dispose]();
    store.dispose();
  });
});
