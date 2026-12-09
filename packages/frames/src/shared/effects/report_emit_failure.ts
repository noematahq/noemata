import type { TriggerContextValue } from './trigger_context.ts';

/** Report emission preparation failure without logging record contents or provider data. */
export function reportEmitFailure(trigger: TriggerContextValue): void {
  trigger.log({
    level: 'error',
    message: 'Failed to prepare emitted records. Detector state will still advance.',
    input: null,
    runId: trigger.runId,
    stepIndex: trigger.stepIndex,
  });
}
