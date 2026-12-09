import { expect, test } from 'vitest';
import type { ExprEmitProps } from '@noemata/frames-schema/effects/emit_schema.ts';
import { selectAlertEmit } from './alert_emit_selection.ts';

test('routes explicit logs and metrics independently while preserving shared controls', () => {
  const emit: ExprEmitProps = {
    multi: {
      where: 'value > 0',
      limit: 5,
      attributes: { team: { literal: 'infra' } },
      events: [
        { log: { body: { literal: 'Review.' } } },
        { metric_gauge: { name: 'usage', value: 'value' } },
      ],
    },
  };
  expect([selectAlertEmit(undefined, true), selectAlertEmit({ log: {} }, false)]).toEqual([
    null,
    null,
  ]);
  expect([selectAlertEmit(emit, true), selectAlertEmit(emit, false)]).toEqual([
    { multi: { ...emit.multi, events: [emit.multi.events[0]] } },
    { multi: { ...emit.multi, events: [emit.multi.events[1]] } },
  ]);
});
