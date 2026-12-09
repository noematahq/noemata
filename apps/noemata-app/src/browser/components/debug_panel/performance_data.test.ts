import { describe, expect, it } from 'vitest';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { buildPerformanceData } from './performance_data.ts';

function query(id: string, cache?: string, fields: Partial<RunQuery> = {}): RunQuery {
  return {
    id,
    owner: { id: 'panel' },
    sourceSQL: `SELECT ${id}`,
    compiledSQL: `SELECT ${id}`,
    start: 0,
    end: 10,
    status: 'ok',
    ...(cache !== undefined && { cache }),
    ...fields,
  };
}

function inspectable(
  id: string,
  queries: RunQuery[],
  errors: RunInspectable['errors'] = [],
): RunInspectable {
  return { id, queries, errors, children: [] };
}

/** The phases of a query bar as `label=duration` pairs, in draw order. */
function serializeSegments(event: WaterfallEvent): string[] {
  return (event.segments ?? []).map((segment) => `${segment.label}=${segment.duration}`);
}

describe('buildPerformanceData', () => {
  it('omits Noemata in-memory cache hits from the waterfall, keeping other cache outcomes', () => {
    const data = buildPerformanceData([
      inspectable('panel', [
        query('remote', 'miss'),
        query('served', 'memory'),
        query('cached', 'hit'),
      ]),
    ]);

    // The inspectable bar plus the two non-memory query bars — the `memory`
    // query contributes neither a bar nor a lookup entry.
    const queryEventIds = data.events
      .filter((event) => event.id.includes(':'))
      .map((event) => event.id);
    expect(queryEventIds).toEqual(['panel:remote', 'panel:cached']);
    expect([...data.queriesByEventId.keys()]).toEqual(['panel:remote', 'panel:cached']);
  });

  it('divides a query bar into the phases its query passed through', () => {
    const data = buildPerformanceData([
      inspectable('panel', [
        query('remote', 'miss', {
          queueWaitMs: 1,
          proxyQueueWaitMs: 2,
          serverElapsedMs: 5,
          proxyUpstreamMs: 6,
        }),
      ]),
    ]);

    const bar = data.events.find((event) => event.id === 'panel:remote')!;
    expect(serializeSegments(bar)).toEqual([
      'Client queue=1',
      'Server queue=2',
      'Database=5',
      'Server=1',
      'Client=1',
    ]);
  });

  it('leaves a failed query undivided so its bar keeps the error fill', () => {
    const data = buildPerformanceData([
      inspectable(
        'panel',
        [query('broken', 'miss', { status: 'error', serverElapsedMs: 6 })],
        [{ id: 'e1', name: 'RuntimeError', message: 'boom', queryIds: ['broken'] }],
      ),
    ]);

    const bar = data.events.find((event) => event.id === 'panel:broken')!;
    expect(serializeSegments(bar)).toEqual([]);
  });

  it('skips an inspectable whose only queries were in-memory cache hits', () => {
    const data = buildPerformanceData([inspectable('panel', [query('served', 'memory')])]);
    // Nothing ran that the waterfall should show → no events at all.
    expect(data.events).toEqual([]);
  });
});
