import type { Table } from '@noemata/table/table.ts';
import {
  PLOT2_CHANNEL_KEYS,
  type PlotChannel,
  type ResolvedMarkChannels,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { MarkColumnNotFoundError } from './plot_errors.ts';

/** Throws when a data-bound mark channel names a column absent from its source table. */
export function assertMarkColumns(
  mark: string,
  channels: ResolvedMarkChannels,
  table: Table,
): void {
  const available = table.names;
  if (available.length === 0) {
    return;
  }
  const missing = new Map<string, string>();
  for (const key of PLOT2_CHANNEL_KEYS) {
    for (const column of channelColumns(channels[key])) {
      if (!available.includes(column)) {
        missing.set(key, column);
      }
    }
  }
  if (missing.size > 0) {
    throw new MarkColumnNotFoundError(mark, missing, available);
  }
}

/** The columns a (possibly list-valued) channel reads; constants read none. */
function channelColumns(channel: PlotChannel | undefined): string[] {
  if (channel === undefined) {
    return [];
  }
  const specs = Array.isArray(channel) ? channel : [channel];
  return specs.filter((spec): spec is string => typeof spec === 'string');
}
