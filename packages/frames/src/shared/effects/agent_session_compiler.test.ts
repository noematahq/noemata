import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { effectOperatorSchema } from '@noemata/frames-schema/effects/effect_operator.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { expectTable } from '../values/lift.ts';
import { decodeStepValue } from '../workflows/runtime/step_value_codec.ts';
import { unavailableCommandRunner } from '../commands/unavailable_command_runner.ts';
import { AgentSessionEffectError } from './agent_session_errors.ts';
import {
  AgentSessionServiceSlot,
  createPreviewAgentSessionService,
  unavailableAgentSessionService,
  type AgentSessionOperation,
  type AgentSessionPreview,
  type AgentSessionService,
} from './agent_session_service.ts';
import { unavailableHTTPService } from './http_service.ts';
import { effectHarness } from './testing/effect_harness.ts';

const harnesses: ReturnType<typeof effectHarness>[] = [];
function harness(agentSessions: AgentSessionService) {
  const value = effectHarness(
    null,
    undefined,
    [],
    null,
    {},
    {
      http: unavailableHTTPService,
      agentSessions,
      commands: unavailableCommandRunner,
      log: () => {},
      emit: { send: () => {}, available: true },
    },
  );
  harnesses.push(value);
  return value;
}
afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.controller.abort();
  }
});

/** A service that records its operations and returns `session-<row>` for each row. */
function recordingService() {
  const operations: (AgentSessionOperation & { idempotencyKey: string })[] = [];
  const service = vi.fn<AgentSessionService>(async (operation, context) => {
    operations.push({ ...operation, idempotencyKey: context.idempotencyKey });
    return operation.sessions.map((_, row) => `session-${row}`);
  });
  return { operations, service };
}

const alerts = {
  '@expr/from_rows': [
    { service: 'checkout', reason: 'error rate' },
    { service: 'cart', reason: 'latency' },
  ],
};

/** The message of the error that failed the run, following causes to the effect's own error. */
function failure(outcome: Awaited<ReturnType<ReturnType<typeof effectHarness>['run']>>) {
  assert('failed' in outcome, JSON.stringify(Object.keys(outcome)));
  let error: unknown = outcome.failed.error;
  while (error instanceof Error && !AgentSessionEffectError.is(error) && error.cause) {
    error = error.cause;
  }
  return AgentSessionEffectError.is(error)
    ? { code: error.code, driver: error.driver, row: error.row }
    : String(error);
}

describe('agent session compiler', () => {
  it('starts one session per input row from per-row prompts and titles', async () => {
    const { operations, service } = recordingService();
    const h = harness(service);
    const steps: WorkflowStepsInput = [
      alerts,
      {
        '@expr/agent_session': {
          claude_code: {
            prompt: { '@expr/handlebars': 'Investigate {{reason}} on {{service}}.' },
            title: { '@expr/handlebars': '{{service}}: {{reason}}' },
            model: 'claude-sonnet-5-5',
            effort: 'low',
          },
        },
      },
    ];
    const result = await h.run(steps);
    assert('completed' in result, JSON.stringify(Object.keys(result)));
    expect({
      operations,
      output: expectTable(decodeStepValue(result.completed.outputs[1])).toRecords(),
    }).toEqual({
      operations: [
        {
          driver: 'claude_code',
          model: 'claude-sonnet-5-5',
          effort: 'low',
          sessions: [
            { prompt: 'Investigate error rate on checkout.', title: 'checkout: error rate' },
            { prompt: 'Investigate latency on cart.', title: 'cart: latency' },
          ],
          idempotencyKey: 'test/1',
        },
      ],
      output: [
        { service: 'checkout', reason: 'error rate', session_id: 'session-0' },
        { service: 'cart', reason: 'latency', session_id: 'session-1' },
      ],
    });
    // A resumed run reads the checkpoint and starts nothing.
    const resumed = await h.run(steps, result.completed.outputs);
    expect('completed' in resumed).toBe(true);
    expect(service).toHaveBeenCalledTimes(1);
  });

  it('uses a string prompt for every row, in the standalone form', async () => {
    const { operations, service } = recordingService();
    const result = await harness(service).run([
      {
        '@expr/agent_session': {
          from: alerts,
          codex: { prompt: 'Summarise the open alerts.' },
        },
      },
    ]);
    assert('completed' in result, JSON.stringify(Object.keys(result)));
    expect(operations).toEqual([
      {
        driver: 'codex',
        model: null,
        effort: null,
        sessions: [
          { prompt: 'Summarise the open alerts.', title: null },
          { prompt: 'Summarise the open alerts.', title: null },
        ],
        idempotencyKey: 'test/0',
      },
    ]);
  });

  it('starts nothing for an empty table and still returns the session_id column', async () => {
    const { service } = recordingService();
    const result = await harness(service).run([
      alerts,
      { '@expr/query': { where: "service = 'none'" } },
      { '@expr/agent_session': { pi: { prompt: { '@expr/handlebars': '{{service}}' } } } },
    ]);
    assert('completed' in result, JSON.stringify(Object.keys(result)));
    const output = expectTable(decodeStepValue(result.completed.outputs[2]));
    expect({
      calls: service.mock.calls.length,
      rows: output.numRows,
      columns: output.names,
    }).toEqual({ calls: 0, rows: 0, columns: ['service', 'reason', 'session_id'] });
  });

  /** A standalone CEL expression over its own rows, which returns one number per row. */
  const numbers = (count: number) => ({
    '@expr/cel': {
      from: { '@expr/from_rows': Array.from({ length: count }, (_, n) => ({ n })) },
      expression: 'n',
    },
  });

  it.each([
    [
      'an empty prompt on one row',
      { prompt: { '@expr/handlebars': '{{missing}}' } },
      { code: 'prompt', driver: null, row: 0 },
    ],
    [
      'a title that is not a string',
      { prompt: 'Investigate.', title: numbers(2) },
      { code: 'title', driver: null, row: 0 },
    ],
    [
      'a title column of another length',
      { prompt: 'Investigate.', title: numbers(1) },
      { code: 'rows', driver: null, row: null },
    ],
  ] as const)('fails the step for %s without starting a session', async (_, settings, expected) => {
    const { service } = recordingService();
    const result = await harness(service).run([
      alerts,
      { '@expr/agent_session': { claude_code: settings } },
    ]);
    expect({ failure: failure(result), calls: service.mock.calls.length }).toEqual({
      failure: expected,
      calls: 0,
    });
  });

  it('uses a scalar prompt and title for every row', async () => {
    const { operations, service } = recordingService();
    const outcome = await harness(service).run([
      alerts,
      {
        '@expr/agent_session': {
          claude_code: {
            prompt: { '@expr/scalar': { '@expr/literal': 'Investigate.' } },
            title: { '@expr/scalar': { '@expr/literal': 'Alerts' } },
          },
        },
      },
    ]);
    assert('completed' in outcome, JSON.stringify(Object.keys(outcome)));
    expect(operations.map(({ sessions }) => sessions)).toEqual([
      [
        { prompt: 'Investigate.', title: 'Alerts' },
        { prompt: 'Investigate.', title: 'Alerts' },
      ],
    ]);
  });

  it.each([
    ['already has a session_id column', [{ session_id: 'taken' }], 'session_id_column'],
    ['has no columns', [{}], 'columns'],
  ] as const)('fails the step when the input %s', async (_, rows, code) => {
    const { service } = recordingService();
    const result = await harness(service).run([
      { '@expr/from_rows': [...rows] },
      { '@expr/agent_session': { claude_code: { prompt: 'Investigate.' } } },
    ]);
    expect({ failure: failure(result), calls: service.mock.calls.length }).toEqual({
      failure: { code, driver: null, row: null },
      calls: 0,
    });
  });

  it('fails the step when the host denies sessions or the service rejects', async () => {
    const slot = new AgentSessionServiceSlot();
    const steps: WorkflowStepsInput = [
      alerts,
      { '@expr/agent_session': { claude_code: { prompt: 'Investigate.' } } },
    ];
    const denied = failure(await harness(unavailableAgentSessionService).run(steps));
    const beforeProvide = failure(await harness(slot.service).run(steps));
    slot.provide(async ({ driver }) => {
      throw new AgentSessionEffectError('agent', { driver });
    });
    const rejected = failure(await harness(slot.service).run(steps));
    const unavailable = { code: 'unavailable', driver: null, row: null };
    expect({ denied, beforeProvide, rejected }).toEqual({
      denied: unavailable,
      beforeProvide: unavailable,
      rejected: { code: 'agent', driver: 'claude_code', row: null },
    });
  });

  it('previews the sessions without prompts and stops the later steps', async () => {
    const previews: AgentSessionPreview[] = [];
    const log = vi.fn();
    const h = effectHarness(
      null,
      undefined,
      [],
      null,
      {},
      {
        http: unavailableHTTPService,
        agentSessions: createPreviewAgentSessionService((preview) => previews.push(preview)),
        commands: unavailableCommandRunner,
        log,
        emit: { send: () => {}, available: true },
      },
    );
    harnesses.push(h);
    const outcome = await h.run([
      alerts,
      {
        '@expr/agent_session': {
          claude_code: { prompt: { '@expr/handlebars': 'Fix {{service}}' }, effort: 'high' },
        },
      },
      { '@expr/log': { message: 'Must not run' } },
    ]);
    assert('previewed' in outcome, JSON.stringify(Object.keys(outcome)));
    expect({ step: outcome.previewed.stepIndex, previews, logs: log.mock.calls }).toEqual({
      step: 1,
      previews: [
        {
          driver: 'claude_code',
          model: null,
          effort: 'high',
          sessions: 2,
          promptBytes: 'Fix checkout'.length + 'Fix cart'.length,
          runId: 'test',
          stepIndex: 1,
        },
      ],
      logs: [],
    });
  });
});

describe('agent session schema', () => {
  const operators = createValidatorFromSchema(effectOperatorSchema);
  const accepts = (input: unknown) => operators.validate({ '@expr/agent_session': input }).valid;

  it('puts every setting in the body of one driver', () => {
    const prompt = { '@expr/handlebars': 'Investigate {{service}}.' };
    expect({
      claudeCode: accepts({ claude_code: { prompt, title: 'Alert', model: 'm', effort: 'max' } }),
      codex: accepts({ codex: { prompt, effort: 'ultra' } }),
      pi: accepts({ pi: { prompt, effort: 'minimal' } }),
      missingPrompt: accepts({ claude_code: { effort: 'low' } }),
      siblingSetting: accepts({ claude_code: { prompt }, effort: 'low' }),
      twoDrivers: accepts({ claude_code: { prompt }, codex: { prompt } }),
      twoDriversWithSource: accepts({ from: 'alerts', claude_code: { prompt }, codex: { prompt } }),
      unknownDriver: accepts({ gemini: { prompt } }),
      otherDriversEffort: accepts({ claude_code: { prompt, effort: 'minimal' } }),
      piUltra: accepts({ pi: { prompt, effort: 'ultra' } }),
      permissionMode: accepts({ claude_code: { prompt, permission_mode: 'plan' } }),
      maxSessions: accepts({ claude_code: { prompt, max_sessions: 2 } }),
    }).toEqual({
      claudeCode: true,
      codex: true,
      pi: true,
      missingPrompt: false,
      siblingSetting: false,
      twoDrivers: false,
      twoDriversWithSource: false,
      unknownDriver: false,
      otherDriversEffort: false,
      piUltra: false,
      permissionMode: false,
      maxSessions: false,
    });
  });
});
