import type { WaterfallEventSegment } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { queryTiming } from '@noemata/frames/shared/debug/query_timing.ts';

/**
 * Where a query's wall time went, in the order the request reached the hops:
 * the client's wait for a permit, the server's wait for one, the database's
 * execution, the server's time around that execution, and what is left for the
 * client. See {@link queryTiming} for how each phase is measured.
 *
 * Each phase has one hue across the whole panel, so `Database` is the same blue
 * in a query's bar and in the span drawer's meter. Every query gets the same
 * five entries, phases of zero length included: the bar and the tooltip leave a
 * zero out, and the span drawer lists it.
 *
 * The return type is the waterfall's phase channel, because the two surfaces
 * that show the breakdown use the same three fields — the Performance tab draws
 * the phases inside the query's bar, and the span drawer lists them.
 */
export function queryPhases(query: RunQuery): WaterfallEventSegment[] {
  const timing = queryTiming(query);
  return [
    { label: 'Client queue', duration: timing.clientQueueMs, color: 'warning' },
    { label: 'Server queue', duration: timing.serverQueueMs, color: 'default' },
    { label: 'Database', duration: timing.databaseMs, color: 'info' },
    { label: 'Server', duration: timing.serverMs, color: 'success' },
    { label: 'Client', duration: timing.clientMs, color: 'muted' },
  ];
}
