import { float64, timestamp, TimeUnit, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { DetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import type { WorkflowRunWindow } from '../runtime/run_window.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { TIME_BUCKET } from '../../db/frame_runtime.ts';
import type { EffectEmitLogRecord } from '../../effects/trigger_context.ts';
import { isEmitLogRecord } from '../../effects/trigger_context.ts';
import type { EncodedStepValue } from '../runtime/step_value_codec.ts';
import { runWorkflowPipeline } from '../runtime/run_pipeline.ts';
import { standaloneWorkflowRuntime } from '../runtime/testing/standalone_workflow_runtime.ts';
import { createWorkflowRegistries } from '../runtime/workflow_registries.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';

const registries = createWorkflowRegistries();
const MINUTE = 60_000;

function failureChain(outcome: object): string {
  if (!('failed' in outcome)) {
    return JSON.stringify(outcome);
  }
  const messages: string[] = [];
  let current: unknown = (outcome as { failed: { error: unknown } }).failed.error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.join(' <- ');
}

/** Occurrence windows on a 5-minute schedule; the series window is the 2h of complete buckets before each end. */
function occurrence(index: number): WorkflowRunWindow {
  const end = Date.UTC(2026, 7, 30, 12, 5) + index * 5 * MINUTE;
  return {
    from: new Date(end - 5 * MINUTE).toISOString(),
    to: new Date(end).toISOString(),
    interval_ms: 5 * MINUTE,
  };
}

/**
 * The canned bucket series the timeseries query returns: 24 five-minute
 * buckets ending at the occurrence end, per service, `checkout` stepping
 * from 100 to 400 at bucket `stepAt` (or never) and `cart` flat.
 */
function seriesTable(window: { to: string }, stepAt: number | null): Table {
  const end = Date.parse(window.to);
  const start = end - 24 * 5 * MINUTE;
  const buckets: Date[] = [];
  const services: string[] = [];
  const values: number[] = [];
  for (let t = 0; t < 24; t += 1) {
    for (const service of ['checkout', 'cart']) {
      buckets.push(new Date(start + t * 5 * MINUTE));
      services.push(service);
      const stepped = service === 'checkout' && stepAt !== null && t >= stepAt;
      values.push((stepped ? 400 : 100) + (t % 3) * 0.5);
    }
  }
  return Table.fromArrays(
    { [TIME_BUCKET]: buckets, ServiceName: services, 'noemata.internal.changes.value': values },
    {
      types: {
        [TIME_BUCKET]: timestamp(TimeUnit.MILLISECOND),
        ServiceName: utf8(),
        'noemata.internal.changes.value': float64(),
      },
    },
  );
}

const DETECTION: DetectionChanges = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'quantile(0.95)(DurationMs)',
  window: '2h',
  kinds: ['step'],
  attributes: { 'subject.type': { literal: 'service' } },
};

async function run(options: {
  execute?: WorkflowExecute;
  window: WorkflowRunWindow;
  stepAt: number | null;
  state?: { entries: Record<string, EncodedStepValue> } | null;
}) {
  const emits: EffectEmitLogRecord[][] = [];
  // The config check fails before any query runs; the behaviour is
  // covered on chDB, since the findings and cursor queries join in SQL.
  const engine = createMockDBEngine({
    query: async () => seriesTable(options.window, options.stepAt),
  });
  const outcome = await runWorkflowPipeline({
    workspace: workflowWorkspace({}),
    runtime: await standaloneWorkflowRuntime(
      engine,
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Changes detector',
          schedule: false,
          execute: options.execute ?? { changes: DETECTION },
        },
        { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
    ),
    runId: 'run-1',
    window: options.window,
    lookbackLimitMs: null,
    state: options.state ?? null,
    services: {
      log: () => {},
      emit: {
        send: (batch) => {
          const { records } = materializeEmitBatch(batch);
          emits.push(records.filter(isEmitLogRecord));
        },
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    signal: new AbortController().signal,
    completed: [],
    progress: null,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries,
    timeoutMs: 5_000,
  });
  return { outcome, emits };
}

describe('execute: { changes }', () => {
  test('a group dimension named like a generated column fails before evaluating', async () => {
    const result = await run({
      window: occurrence(0),
      stepAt: null,
      execute: { changes: { ...DETECTION, group_by: 'change_boundary' } },
    });
    expect(failureChain(result.outcome)).toContain('may not be named "change_boundary"');
    expect(result.emits).toEqual([]);
  });
});
