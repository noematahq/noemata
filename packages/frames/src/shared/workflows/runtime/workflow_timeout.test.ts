import { describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { DEFAULT_UNSCHEDULED_WORKFLOW_TIMEOUT_MS, workflowTimeoutMs } from './workflow_timeout.ts';

function workflow(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    enabled: true,
    title: 'Check',
    schedule: { every: '15m' },
    execute: { steps: [{ '@expr/literal': 1 }] },
    ...overrides,
  };
}

const window = {
  from: '2026-09-09T12:00:00.000Z',
  to: '2026-09-09T12:15:00.000Z',
  interval_ms: 15 * 60_000,
};

describe('workflowTimeoutMs', () => {
  it('uses the occurrence interval as the scheduled-run deadline', () => {
    expect(workflowTimeoutMs(workflow(), window)).toBe(15 * 60_000);
  });

  it('uses a configured pathological-runtime threshold when it is stricter', () => {
    expect(workflowTimeoutMs(workflow({ timeout: '2m' }), window)).toBe(2 * 60_000);
  });

  it('does not let a configured timeout extend beyond the cadence', () => {
    expect(workflowTimeoutMs(workflow({ timeout: '1h' }), window)).toBe(15 * 60_000);
  });

  it('uses the configured timeout for a run without an occurrence window', () => {
    expect(workflowTimeoutMs(workflow({ schedule: false, timeout: '5m' }), null)).toBe(5 * 60_000);
  });

  it('does not treat an unscheduled evaluation range as a cadence', () => {
    expect(
      workflowTimeoutMs(workflow({ schedule: false, timeout: '1h' }), {
        ...window,
        interval_ms: 15 * 60_000,
      }),
    ).toBe(60 * 60_000);
  });

  it('keeps a bounded fallback for a run with no schedule or configured timeout', () => {
    expect(workflowTimeoutMs(workflow({ schedule: false }), null)).toBe(
      DEFAULT_UNSCHEDULED_WORKFLOW_TIMEOUT_MS,
    );
  });
});
