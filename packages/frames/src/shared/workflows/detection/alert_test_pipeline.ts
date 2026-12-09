import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  AlertLevelCondition,
  AlertStateDefinition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  WorkflowExecute,
  WorkflowStepsInput,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { EffectEmitRecord, EffectServices } from '../../effects/trigger_context.ts';
import { exportedRunState, runWorkflowPipeline } from '../runtime/run_pipeline.ts';
import { standaloneWorkflowRuntime } from '../runtime/testing/standalone_workflow_runtime.ts';
import type { EncodedStepValue } from '../runtime/step_value_codec.ts';
import { createWorkflowRegistries } from '../runtime/workflow_registries.ts';
import type { WorkflowRunWindow } from '../runtime/run_window.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import { expectAlertResult, type AlertStageProps } from './alert_compiler.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';
import type { AlertFlagSource } from './alert_config.ts';
import { AlertMachine } from './alert_machine.ts';
import { ALERT_KEY_COLUMN, ALERT_STATE_KEY } from './alert_state.ts';
import {
  ALERT_FLAG_COLUMNS,
  ALERT_PRESENT_COLUMN,
  alertEnterColumn,
  alertLeaveColumn,
} from './alert_columns.ts';
import { selectAlertEmit } from './alert_emit_selection.ts';
import { DEFAULT_ALERT_EMIT } from './resolve_alert_emit.ts';
import { alertMetricEmit, alertRecordEmit, type AlertRecordProps } from './alert_record_emit.ts';

/**
 * Runs `@expr/alert` over literal evaluations through the workflow pipeline
 * on the mock engine, where every machine query plans in memory; the tests
 * of the alert compiler and of the transition queries share it.
 */

export const ALERT_TEST_REF = '@frames/wf.workflows.json#detector';
const ALERT_TEST_WINDOW = {
  from: '2026-08-30T11:59:00.000Z',
  to: '2026-08-30T12:00:00.000Z',
  interval_ms: 60_000,
};

const registries = createWorkflowRegistries();

/** One evaluation row: the instance, its reading, and the level the variant's conditions evaluated to. */
export interface AlertTestRow {
  service: string;
  value: number | null;
  evaluated: AlertLevel | null;
}

/**
 * The key an evaluation statement computes for the group values `values`
 * (`groupKey`), for tests whose evaluation is a literal or a canned result.
 */
export function alertTestKey(values: readonly (string | null)[]): string {
  if (values.length === 0) {
    return '~';
  }
  return values
    .map((value) => {
      if (value === null) {
        return '~null';
      }
      if (value === '') {
        return '~empty';
      }
      return value.replaceAll('~', '~~').replaceAll(',', '~,');
    })
    .join(',');
}

/** The key column of rows with the group values `rows`, in row order ({@link alertTestKey}). */
export function alertTestKeys(
  rows: readonly (readonly (string | null)[])[],
): Record<string, string[]> {
  return { [ALERT_KEY_COLUMN]: rows.map(alertTestKey) };
}

/**
 * The lowered evaluation a variant would compile: the present marker, the
 * value, per level an enter flag set when the row evaluated to that level
 * and a leave flag set when it did not, and the key over `groupBy`, which is
 * `['service']` or empty.
 */
export function alertTestEvaluation(
  rows: readonly AlertTestRow[],
  groupBy: readonly string[] = ['service'],
) {
  return {
    '@expr/data_table': {
      '@expr/literal': rows.map((row) => ({
        service: row.service,
        value: row.value,
        [ALERT_PRESENT_COLUMN]: 1,
        ...Object.fromEntries(
          ALERT_LEVELS.flatMap((level) => [
            [alertEnterColumn(level), row.evaluated === level ? 1 : 0],
            [alertLeaveColumn(level), row.evaluated === level ? 0 : 1],
          ]),
        ),
        [ALERT_KEY_COLUMN]: alertTestKey(groupBy.length === 0 ? [] : [row.service]),
      })),
    },
  };
}

/**
 * The presence marker and the flag columns of rows that entered the levels
 * `entered`, in row order: each row enters its level, `null` for none, and
 * leaves every other level.
 */
export function alertTestFlags(entered: readonly (AlertLevel | null)[]): Record<string, number[]> {
  return {
    [ALERT_PRESENT_COLUMN]: entered.map(() => 1),
    ...Object.fromEntries(
      ALERT_LEVELS.flatMap((level) => [
        [alertEnterColumn(level), entered.map((row) => (row === level ? 1 : 0))],
        [alertLeaveColumn(level), entered.map((row) => (row === level ? 0 : 1))],
      ]),
    ),
  };
}

/**
 * The evaluation of a detection whose transition computes the flags: the
 * value and the key over `groupBy`, which is `['service']` or empty.
 */
export function alertTestReadings(
  rows: readonly Pick<AlertTestRow, 'service' | 'value'>[],
  groupBy: readonly string[] = ['service'],
) {
  return {
    '@expr/data_table': {
      '@expr/literal': rows.map((row) => ({
        service: row.service,
        value: row.value,
        [ALERT_KEY_COLUMN]: alertTestKey(groupBy.length === 0 ? [] : [row.service]),
      })),
    },
  };
}

/** The columns of an {@link alertTestReadings} evaluation. */
export const ALERT_TEST_READING_COLUMNS: readonly string[] = ['service', 'value', ALERT_KEY_COLUMN];

/** The columns of an {@link alertTestEvaluation}. */
export const ALERT_TEST_COLUMNS: readonly string[] = [
  'service',
  'value',
  ...ALERT_FLAG_COLUMNS,
  ALERT_KEY_COLUMN,
];

/**
 * One checkpointed step, composed exactly as a variant's fold would compile
 * it: the evaluation, the alert machine over it, and the state staged via
 * `@expr/set_step_state`. The cast is the same confinement the node
 * builders use.
 */
export function alertTestStep(
  evaluation: unknown,
  definition: AlertStateDefinition<unknown>,
  options: {
    groupBy?: readonly string[];
    /** Evaluation columns the machine carries in its state beside the group dimensions. */
    carried?: readonly string[];
    /**
     * The columns of `evaluation`, in order; by default the columns of an
     * {@link alertTestEvaluation} for the definition's configured levels.
     */
    columns?: readonly string[];
    conditions?: Partial<Record<AlertLevel, AlertLevelCondition>>;
    /** See `AlertMachineInput.flags`; by default the evaluation selects the flags. */
    flags?: AlertFlagSource;
    holdWhen?: (table: Table) => boolean;
    emitRecords?: boolean;
    /** Emits the default alert-level gauge beside the transition logs. */
    alertGauge?: boolean;
  } = {},
): WorkflowStepsInput[0] {
  const groupBy = options.groupBy ?? ['service'];
  const build = testInterning.cached;
  const groups = build.object(AlertGroupsNode, { names: groupBy });
  const { identity } = groups;
  const machine = new AlertMachine(build, {
    definition,
    groups,
    carriedColumns: options.carried ?? [],
    evaluationColumns: options.columns ?? ALERT_TEST_COLUMNS,
    valueColumn: 'value',
    conditions: options.conditions ?? {},
    flags: options.flags ?? 'evaluation',
    retire: null,
    stepIndex: 0,
    kept: false,
  });
  const alert: AlertStageProps = {
    machine,
    persistState: true,
    ...(options.holdWhen !== undefined && { holdWhen: options.holdWhen }),
  };
  const site = { kind: 'threshold' as const, identity, observedRoute: null };
  return {
    '@expr/pipeline': [
      evaluation,
      { '@expr/alert': alert },
      ...(options.emitRecords === false
        ? []
        : [
            {
              '@expr/alert_record': {
                records: [
                  alertRecordEmit(
                    build,
                    {
                      emissionIndex: 0,
                      persistent: true,
                      emit: { log: {} },
                      body: definition.body ?? null,
                      attributes: null,
                      resourceAttributes: null,
                    },
                    { ...site, columns: machine.transitionColumns },
                    machine.kept,
                  ),
                ],
                metrics: !options.alertGauge
                  ? null
                  : alertMetricEmit(
                      build,
                      {
                        emit: selectAlertEmit(DEFAULT_ALERT_EMIT, false)!,
                        attributes: null,
                        resourceAttributes: null,
                        recommend: null,
                        change: null,
                        time: null,
                      },
                      { ...site, columns: machine.outputColumns },
                      machine.kept,
                    ),
                workflowFrame: null,
              } satisfies AlertRecordProps,
            },
          ]),
      {
        // Stages the machine state without a retirement context: these stages
        // match no detection definition, so the state reads as unsupported.
        '@expr/set_step_state': {
          state: (value: unknown) => {
            const { state } = expectAlertResult(value);
            if (state === null) {
              throw new TypeError('Expected persistent alert state');
            }
            return { [ALERT_STATE_KEY]: state.numRows === 0 ? { remove: {} } : { set: state } };
          },
          output: (value: unknown) => expectAlertResult(value).output,
        },
      },
    ],
  } as unknown as WorkflowStepsInput[0];
}

/**
 * Runs workflow steps or a detection definition on the mock engine. Database
 * queries return `evaluation`, and alert machine queries run in memory.
 */
export async function runAlertPipeline(
  options: ({ steps: WorkflowStepsInput } | { execute: WorkflowExecute }) & {
    evaluation?: Table;
    window?: WorkflowRunWindow | null;
    state?: { entries: Record<string, EncodedStepValue> } | null;
    completed?: readonly EncodedStepValue[];
    services?: Partial<EffectServices>;
  },
) {
  const emits: EffectEmitRecord[][] = [];
  const lifetime = new AbortController();
  try {
    const outcome = await runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await standaloneWorkflowRuntime(
        createMockDBEngine(
          options.evaluation === undefined ? {} : { query: async () => options.evaluation! },
        ),
        WorkflowNode.of(
          {
            enabled: true,
            title: 'Alert detector',
            schedule: false,
            execute: 'execute' in options ? options.execute : { steps: options.steps },
          },
          { ref: ALERT_TEST_REF, contextDocuments: [] },
          TEST_NODE_HOST,
        ),
      ),
      runId: 'run-1',
      window: options.window === undefined ? ALERT_TEST_WINDOW : options.window,
      lookbackLimitMs: null,
      state: options.state ?? null,
      services: {
        log: () => {},
        emit: {
          send: (batch) => {
            const { records } = materializeEmitBatch(batch);
            emits.push(records);
          },
          available: true,
        },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
        ...options.services,
      },
      signal: lifetime.signal,
      completed: options.completed ?? [],
      progress: null,
      onStepCompleted: async () => {},
      onProgress: async () => {},
      registries,
      timeoutMs: 5_000,
    });
    return { outcome, emits };
  } finally {
    lifetime.abort();
  }
}

/** The outputs of a completed run; a failed run throws with its cause chain. */
export function completedOutputs(outcome: object): unknown[] {
  if (!('completed' in outcome)) {
    const messages: string[] = [];
    let current: unknown = (outcome as { failed: { error: unknown } }).failed.error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    throw new Error(`expected completion, got: ${messages.join(' <- ')}`);
  }
  return (outcome as { completed: { outputs: unknown[] } }).completed.outputs;
}

/**
 * Returns the next occurrence's state by applying the completed run's writes
 * and removals to the state the run started from.
 */
export function carriedState(
  outcome: object,
  seed: { entries: Record<string, EncodedStepValue> } | null,
): { entries: Record<string, EncodedStepValue> } | null {
  return exportedRunState(seed, completedOutputs(outcome) as []);
}

/** The state a completed run started without state exports; throws when the run carries none. */
export function requireCarriedState(outcome: object): {
  entries: Record<string, EncodedStepValue>;
} {
  const state = carriedState(outcome, null);
  if (state === null) {
    throw new Error('expected the run to carry alert state');
  }
  return state;
}

/** The DetectionConfigError on the failure's cause chain, or null. */
export function configCause(error: unknown): DetectionConfigError | null {
  let current: unknown = error;
  while (current instanceof Error) {
    if (DetectionConfigError.is(current)) {
      return current;
    }
    current = (current as Error).cause;
  }
  return null;
}
