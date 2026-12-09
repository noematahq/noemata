import type { Attributes } from './attributes.ts';
import type { ExemplarValue } from './metric.ts';
import { type TimeInput, toUnixNano } from './time.ts';

export interface ExemplarInit {
  value: number;
  /** Time of the observation. Defaults to the parent point's time. */
  timeUnixNano?: TimeInput;
  traceId?: string;
  spanId?: string;
  filteredAttributes?: Attributes;
}

export function toExemplarValue(init: ExemplarInit, fallbackTimeNano: bigint): ExemplarValue {
  return {
    filteredAttributes: init.filteredAttributes ?? {},
    timeUnixNano:
      init.timeUnixNano !== undefined ? toUnixNano(init.timeUnixNano) : fallbackTimeNano,
    value: init.value,
    spanId: init.spanId,
    traceId: init.traceId,
  };
}
