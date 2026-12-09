import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';

/** Routes logs over lifecycle transitions and metrics over the evaluated rows. */
export function selectAlertEmit(
  emit: ComposedEmitProps | undefined,
  logs: boolean,
): ComposedEmitProps | null {
  if (emit === undefined) {
    return null;
  }
  if (!('multi' in emit)) {
    return 'log' in emit === logs ? emit : null;
  }
  const events = emit.multi.events.filter((event) => 'log' in event === logs);
  if (events.length === emit.multi.events.length) {
    return emit;
  }
  return events.length === 0 ? null : { multi: { ...emit.multi, events } };
}
