import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type {
  FramesIntegrationContext,
  SyntheticLog,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { coreWorkflowsHost } from './core_workflows_view.ts';
import {
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  T0,
  type ScenarioState,
} from './detection_scenario.ts';

const root = new URL('../../../../../packages/integrations/noemata/frames/', import.meta.url);
const hourMs = 3_600_000;
let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

type PackRule = 'workflow_failing' | 'workflow_failure_rate';

/** Compiles `@core/views/workflows` over a fresh logs table, beside the pack's workflow detectors. */
async function setUp() {
  const detectors = JSON.parse(readFileSync(new URL('detectors.workflows.json', root), 'utf8')) as {
    workflows: Record<PackRule, { execute: WorkflowExecute }>;
  };
  const dataset = await ctx.createDataset();
  const host = await coreWorkflowsHost(ctx, dataset, {
    DeploymentEnvironment: "ResourceAttributes['deployment.environment.name']",
  });
  return { detectors, dataset, host };
}

it('fires after three consecutive passes whose latest run failed, holding across passes without a run', async () => {
  const { detectors, dataset, host: scenarioHost } = await setUp();
  using host = scenarioHost;
  const record = (ref: string, run: string, outcome: string, hour: number): SyntheticLog => ({
    service: 'noemata-server',
    severity: 'INFO',
    eventName: 'noemata.workflow.run',
    scope: { name: 'noemata.workflows' },
    body: 'Run finished',
    timestampMs: T0 + hour * hourMs + 60_000,
    attributes: {
      'noemata.workflow.ref': ref,
      'noemata.workflow.run_id': `${ref}-${run}`,
      'run.outcome': outcome,
      ...(outcome === 'failed' && { 'run.error': `${ref} ${run} failed`, 'run.failed_step': '1' }),
    },
  });
  const logs = [
    record('hourly', 'h0', 'failed', 0),
    record('hourly', 'h1', 'failed', 1),
    record('hourly', 'h2', 'failed', 2),
    record('hourly', 'h3', 'completed', 3),
    record('hourly', 'h4', 'failed', 4),
    record('hourly', 'h5', 'failed', 5),
    record('hourly', 'h6', 'aborted', 6),
    record('hourly', 'h6', 'failed', 6),
    record('daily', 'd0', 'failed', 0),
    record('daily', 'd1', 'failed', 24),
    record('daily', 'd2', 'failed', 48),
  ];
  let state: ScenarioState = null;
  const events: Array<Record<string, unknown>> = [];
  try {
    // All rows are present before evaluation, including future outcomes.
    await dataset.ingest({ spans: [], logs });
    // Each pass checks five minutes around the hour mark. Hours 7 and 30 have no run.
    const definition = scenarioDefinition('failures', detectors.workflows.workflow_failing.execute);
    for (const hour of [0, 1, 2, 3, 4, 5, 6, 7, 24, 30, 48]) {
      const end = T0 + hour * hourMs + 300_000;
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(host, definition),
        runId: `failures-${hour}`,
        state,
        window: {
          from: new Date(end - 300_000).toISOString(),
          to: new Date(end).toISOString(),
          interval_ms: 300_000,
        },
      });
      state = result.state;
      events.push(
        ...result.records
          .map((record) => ({
            hour,
            workflow: record.attributes['noemata.detection.group.WorkflowRef'],
            kind: record.attributes['noemata.alert.transition'],
            failed: record.attributes['noemata.threshold.value'],
            error: record.attributes['run.error'],
            step: record.attributes['run.failed_step'],
          }))
          .sort((a, b) => String(a.workflow).localeCompare(String(b.workflow))),
      );
    }
    expect(events).toEqual([
      // Three consecutive failed runs fire; the record carries the latest run's error.
      { hour: 2, workflow: 'hourly', kind: 'fired', failed: 1, error: 'hourly h2 failed', step: 1 },
      // A completed run resolves and carries no error.
      {
        hour: 3,
        workflow: 'hourly',
        kind: 'resolved',
        failed: 0,
        error: undefined,
        step: undefined,
      },
      // A completed run resets the count. The latest h6 outcome is failed after its aborted attempt.
      { hour: 6, workflow: 'hourly', kind: 'fired', failed: 1, error: 'hourly h6 failed', step: 1 },
      // Passes without runs hold the current alert state and failure count. The daily rule fires after
      // its third failed run, two days after the first.
      { hour: 48, workflow: 'daily', kind: 'fired', failed: 1, error: 'daily d2 failed', step: 1 },
    ]);
  } finally {
    await dataset.dispose();
  }
});

it('fires once per environment when a sustained share of all runs fails', async () => {
  const { detectors, dataset, host: scenarioHost } = await setUp();
  using host = scenarioHost;
  const fiveMinutesMs = 300_000;
  /** `runs` records in pass `pass` of `environment`, the first `failed` of them failed, one workflow each. */
  const pass = (environment: string, index: number, runs: number, failed: number): SyntheticLog[] =>
    Array.from({ length: runs }, (_, run) => ({
      service: 'noemata-server',
      severity: 'INFO',
      eventName: 'noemata.workflow.run',
      scope: { name: 'noemata.workflows' },
      body: 'Run finished',
      timestampMs: T0 + index * fiveMinutesMs + 1_000 + run,
      resourceAttributes: { 'deployment.environment.name': environment },
      attributes: {
        'noemata.workflow.ref': `@frames/pack/detectors.workflows.json#rule_${run}`,
        'noemata.workflow.run_id': `${environment}-${index}-${run}`,
        'run.outcome': run < failed ? 'failed' : 'completed',
        ...(run < failed && { 'run.error': 'Workflow step 0 failed: Timeout error.' }),
      },
    }));
  const logs = [
    // production: 10%, 30%, 75%, 30%, 5% of 40 runs.
    ...pass('production', 0, 40, 4),
    ...pass('production', 1, 40, 12),
    ...pass('production', 2, 40, 30),
    ...pass('production', 3, 40, 12),
    ...pass('production', 4, 40, 2),
    // staging: one pass at 60% is a burst, not a sustained failure.
    ...pass('staging', 1, 40, 24),
    ...pass('staging', 2, 40, 0),
    // development: every run fails, but 10 runs a pass is below the 20-run floor.
    ...pass('development', 1, 10, 10),
    ...pass('development', 2, 10, 10),
  ];
  let state: ScenarioState = null;
  const events: Array<Record<string, unknown>> = [];
  try {
    await dataset.ingest({ spans: [], logs });
    const definition = scenarioDefinition(
      'failure-rate',
      detectors.workflows.workflow_failure_rate.execute,
    );
    for (const index of [0, 1, 2, 3, 4]) {
      const from = T0 + index * fiveMinutesMs;
      const result = await runOccurrence({
        runtime: await occurrenceRuntime(host, definition),
        runId: `failure-rate-${index}`,
        state,
        window: {
          from: new Date(from).toISOString(),
          to: new Date(from + fiveMinutesMs).toISOString(),
          interval_ms: fiveMinutesMs,
        },
      });
      state = result.state;
      events.push(
        ...result.records.map((record) => ({
          pass: index,
          environment: record.attributes['noemata.detection.group.DeploymentEnvironment'],
          kind: record.attributes['noemata.alert.transition'],
          level: record.attributes['noemata.alert.level'],
          share: record.attributes['noemata.threshold.value'],
          failing: record.attributes['run.failing_workflows'],
          error: record.attributes['run.error'],
        })),
      );
    }
    expect(events).toEqual([
      // Two passes above a level fire once, at the level of the second pass.
      {
        pass: 2,
        environment: 'production',
        kind: 'fired',
        level: 'critical',
        share: 0.75,
        failing: 30,
        error: 'Timeout error.',
      },
      {
        pass: 3,
        environment: 'production',
        kind: 'de-escalated',
        level: 'warning',
        share: 0.3,
        failing: 12,
        error: 'Timeout error.',
      },
      {
        pass: 4,
        environment: 'production',
        kind: 'resolved',
        level: undefined,
        share: 0.05,
        failing: 2,
        error: 'Timeout error.',
      },
    ]);
  } finally {
    await dataset.dispose();
  }
});
