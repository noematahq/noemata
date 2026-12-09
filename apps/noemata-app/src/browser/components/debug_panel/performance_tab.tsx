import { useCallback, useMemo } from 'react';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { WaterfallComponent } from '../elements/waterfall/waterfall_component.tsx';
import { buildPerformanceData } from './performance_data.ts';
import { TabEmptyState } from './tab_empty_state.tsx';

/**
 * The Performance tab: a compact waterfall of every query invocation across
 * the frame's inspectables, each bar divided into the phases of its query's
 * time. Clicking a query row — its label or its bar — opens the query's span
 * detail.
 */
export function PerformanceTab({
  inspectables,
  onSelectQuery,
}: {
  inspectables: RunInspectable[];
  onSelectQuery(query: RunQuery): void;
}) {
  const { events, queriesByEventId } = useMemo(
    () => buildPerformanceData(inspectables),
    [inspectables],
  );
  // A query row is clickable across its whole width: the header cell fires
  // `onHeaderClick`, the bar fires `onBarClick`. Wire both to the same lookup
  // so clicking the SQL label opens the flyout just like clicking the bar
  // (group/inspectable rows have no query and stay inert).
  const selectEvent = useCallback(
    (event: WaterfallEvent) => {
      const query = queriesByEventId.get(event.id);
      if (query) {
        onSelectQuery(query);
      }
    },
    [queriesByEventId, onSelectQuery],
  );
  if (events.length === 0) {
    return (
      <TabEmptyState>No queries captured. Interact with the frame, or reload it.</TabEmptyState>
    );
  }
  return (
    <WaterfallComponent events={events} onHeaderClick={selectEvent} onBarClick={selectEvent} />
  );
}
