import { beforeAll, expect, test, vi } from 'vitest';
import type { WorkflowDefinitionOverride } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { preloadWorkflowModules } from '@noemata/frames/shared/workflows/runtime/preload_workflow_modules.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { testWorkflows, previewWindow } from './test_workflows.ts';

const now = new Date('2026-09-16T12:03:00Z');
const minutes = (count: number) => count * 60_000;

// Load compiler modules before the timed test so a timeout cannot leave imports
// unfinished for later files in the worker.
beforeAll(() => preloadWorkflowModules(createWorkflowRegistries()));

test('caps a preview to maxWindowMs, keeping a scheduled interval', () => {
  expect({
    daily: previewWindow({ every: '1d' }, now, minutes(15)),
    burnRate: previewWindow({ every: '5m', window: '30d' }, now, minutes(15)),
    short: previewWindow({ every: '5m' }, now, minutes(15)),
    unscheduled: previewWindow(false, now, minutes(15)),
  }).toEqual({
    daily: {
      from: '2026-09-15T23:45:00.000Z',
      to: '2026-09-16T00:00:00.000Z',
      interval_ms: 86_400_000,
    },
    burnRate: {
      from: '2026-09-16T11:55:00.000Z',
      to: '2026-09-16T12:00:00.000Z',
      interval_ms: minutes(5),
    },
    short: {
      from: '2026-09-16T11:55:00.000Z',
      to: '2026-09-16T12:00:00.000Z',
      interval_ms: minutes(5),
    },
    unscheduled: {
      from: '2026-09-16T11:48:00.000Z',
      to: '2026-09-16T12:03:00.000Z',
      interval_ms: minutes(15),
    },
  });
});

test('rejects a missing branch declaration before HTTP preview', async () => {
  const files = await createFrameFixture({
    '@frames/test.workflows.json': {
      workflows: {
        test: {
          title: 'Test',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/from_rows': [{ value: 1 }] }] },
          then: {
            '@expr/http': {
              url: 'https://example.com',
              authentication: {
                bearer: { '@expr/secret': './missing.secret.json' },
              },
            },
          },
        },
      },
    },
  });
  const controller = new AbortController();
  try {
    const result = await testWorkflows({
      checkCredential: async () => {},
      frameStore: files.store(),
      dbEngine: createMockDBEngine(),
      signal: controller.signal,
      logger: SILENT_LOGGER,
      maxWindowMs: 60_000,
    });
    expect({
      ok: result.ok,
      errors: [...result.loadErrors.keys()],
      outcomes: result.outcomes,
    }).toEqual({ ok: false, errors: ['@frames/test.workflows.json'], outcomes: [] });
  } finally {
    controller.abort();
  }
});

test('previews agent sessions without queueing a prompt and stops at their step', async () => {
  const files = await createFrameFixture({
    '@frames/test.workflows.json': {
      workflows: {
        test: {
          title: 'Test',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ service: 'checkout' }, { service: 'cart' }] },
              {
                '@expr/agent_session': {
                  claude_code: {
                    prompt: { '@expr/handlebars': 'Investigate {{service}}.' },
                    effort: 'low',
                  },
                },
              },
              { '@expr/log': { message: 'After the sessions' } },
            ],
          },
        },
      },
    },
  });
  const controller = new AbortController();
  try {
    const result = await testWorkflows({
      checkCredential: async () => {},
      frameStore: files.store(),
      dbEngine: createMockDBEngine(),
      signal: controller.signal,
      logger: SILENT_LOGGER,
      maxWindowMs: 60_000,
    });
    expect({
      ok: result.ok,
      outcomes: result.outcomes.map(({ ok, stoppedAtStep, agentSessions }) => ({
        ok,
        stoppedAtStep,
        agentSessions: agentSessions?.map(({ runId: _runId, ...preview }) => preview),
      })),
    }).toEqual({
      ok: true,
      outcomes: [
        {
          ok: true,
          stoppedAtStep: 1,
          agentSessions: [
            {
              driver: 'claude_code',
              model: null,
              effort: 'low',
              sessions: 2,
              promptBytes: 'Investigate checkout.'.length + 'Investigate cart.'.length,
              stepIndex: 1,
            },
          ],
        },
      ],
    });
  } finally {
    controller.abort();
  }
});

test('previews a command without running it and evaluates the later steps', async () => {
  const files = await createFrameFixture({
    '@frames/test.workflows.json': {
      workflows: {
        test: {
          title: 'Test',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/command': { 'resource/prune': { dry_run: true } } },
              { '@expr/log': { message: 'After the prune' } },
            ],
          },
        },
      },
    },
  });
  const controller = new AbortController();
  try {
    const result = await testWorkflows({
      checkCredential: async () => {},
      frameStore: files.store(),
      dbEngine: createMockDBEngine(),
      signal: controller.signal,
      logger: SILENT_LOGGER,
      maxWindowMs: 60_000,
    });
    expect({
      ok: result.ok,
      outcomes: result.outcomes.map(({ ok, stoppedAtStep, commands }) => ({
        ok,
        stoppedAtStep,
        commands,
      })),
    }).toEqual({
      ok: true,
      outcomes: [
        {
          ok: true,
          stoppedAtStep: undefined,
          commands: [{ command: 'resource/prune', args: { dry_run: true } }],
        },
      ],
    });
  } finally {
    controller.abort();
  }
});

test('checks shared branch references once and attributes failure to each workflow', async () => {
  const workflow: WorkflowDefinitionOverride = {
    title: 'Test',
    enabled: true,
    schedule: false,
    execute: { steps: [{ '@expr/from_rows': [{ value: 1 }] }] },
    then: {
      '@expr/http': {
        url: 'https://example.com',
        authentication: { bearer: { '@expr/secret': './token.secret.json' } },
      },
    },
  };
  const files = await createFrameFixture({
    '@frames/test.workflows.json': { workflows: { first: workflow, second: workflow } },
    '@frames/token.secret.json': { source: { managed: { revision: 'r1' } } },
  });
  const controller = new AbortController();
  const checkCredential = vi.fn(async () => {
    throw new Error('Credential revision is missing');
  });
  try {
    const result = await testWorkflows({
      frameStore: files.store(),
      dbEngine: createMockDBEngine(),
      signal: controller.signal,
      logger: SILENT_LOGGER,
      maxWindowMs: 60_000,
      checkCredential,
      concurrency: 2,
    });
    expect({
      ok: result.ok,
      errors: result.outcomes.map((o) => o.error),
      checks: checkCredential.mock.calls.length,
    }).toEqual({
      ok: false,
      errors: ['Credential revision is missing', 'Credential revision is missing'],
      checks: 1,
    });
  } finally {
    controller.abort();
  }
});

test('locates a failed workflow step in its authored file', async () => {
  const files = await createFrameFixture({
    '@frames/test.workflows.json': JSON.stringify(
      {
        workflows: {
          broken: {
            title: 'Broken',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/get': 'missing' }] },
          },
        },
      },
      null,
      2,
    ),
  });
  const controller = new AbortController();
  try {
    const report = await testWorkflows({
      frameStore: files.store(),
      dbEngine: createMockDBEngine(),
      signal: controller.signal,
      logger: SILENT_LOGGER,
      maxWindowMs: 60_000,
      timeoutMs: 100,
      checkCredential: async () => {},
    });
    expect(report.outcomes[0]).toMatchObject({
      ok: false,
      stepIndex: 0,
      source: { path: '@frames/test.workflows.json' },
    });
    expect(report.outcomes[0]!.source!.line).toBeGreaterThan(1);
  } finally {
    controller.abort();
  }
});
