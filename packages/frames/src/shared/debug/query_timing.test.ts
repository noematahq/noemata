import { describe, expect, it } from 'vitest';
import type { RunQuery } from './frame_run_telemetry.ts';
import { queryTiming } from './query_timing.ts';

function query(fields: Partial<RunQuery>): RunQuery {
  return {
    id: 'span-1',
    owner: { id: 'panel' },
    sourceSQL: 'SELECT 1',
    compiledSQL: 'SELECT 1',
    start: 1_000,
    end: 1_200,
    status: 'ok',
    ...fields,
  };
}

describe('queryTiming', () => {
  it('splits the span across the two queues, the database, the server and the client', () => {
    const timing = queryTiming(
      query({
        queueWaitMs: 10,
        proxyQueueWaitMs: 20,
        serverElapsedMs: 120,
        proxyUpstreamMs: 135,
      }),
    );
    expect(timing).toEqual({
      totalMs: 200,
      clientQueueMs: 10,
      serverQueueMs: 20,
      databaseMs: 120,
      // The upstream request took 15ms longer than the query it carried.
      serverMs: 15,
      clientMs: 35,
    });
  });

  it('attributes the whole span to the client when no hop reported anything', () => {
    expect(queryTiming(query({}))).toEqual({
      totalMs: 200,
      clientQueueMs: 0,
      serverQueueMs: 0,
      databaseMs: 0,
      serverMs: 0,
      clientMs: 200,
    });
  });

  it('leaves the server at zero when the database claims the whole upstream request', () => {
    // A database that sends its summary with the last chunk reports elapsed
    // time covering the streaming the upstream measurement stopped before.
    const timing = queryTiming(query({ serverElapsedMs: 150, proxyUpstreamMs: 90 }));
    expect(timing).toMatchObject({ databaseMs: 150, serverMs: 0, clientMs: 50 });
  });

  it('gives a cache hit its queue waits and no database time', () => {
    expect(queryTiming(query({ cache: 'hit', queueWaitMs: 5, proxyQueueWaitMs: 15 }))).toEqual({
      totalMs: 200,
      clientQueueMs: 5,
      serverQueueMs: 15,
      databaseMs: 0,
      serverMs: 0,
      clientMs: 180,
    });
  });

  it('caps each phase at what the ones before it left of the span', () => {
    // The database reports more elapsed time than the client span measured.
    expect(queryTiming(query({ serverElapsedMs: 260 }))).toEqual({
      totalMs: 200,
      clientQueueMs: 0,
      serverQueueMs: 0,
      databaseMs: 200,
      serverMs: 0,
      clientMs: 0,
    });
    // Two queue waits that already cover the span leave nothing for the rest.
    expect(
      queryTiming(query({ queueWaitMs: 150, proxyQueueWaitMs: 120, serverElapsedMs: 120 })),
    ).toEqual({
      totalMs: 200,
      clientQueueMs: 150,
      serverQueueMs: 50,
      databaseMs: 0,
      serverMs: 0,
      clientMs: 0,
    });
  });
});
