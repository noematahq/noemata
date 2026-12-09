import { assert, expect, test, vi } from 'vitest';
import { unavailableCommandRunner } from '../commands/unavailable_command_runner.ts';
import { effectHarness } from './testing/effect_harness.ts';
import { createPreviewHTTPService, type HTTPPreview } from './http_service.ts';
import { unavailableAgentSessionService } from './agent_session_service.ts';
import { PreviewStop } from './preview_stop.ts';

test('preview captures safe HTTP metadata, never resolves credentials and stops dependent steps', async () => {
  const requests: HTTPPreview[] = [];
  const send = vi.fn();
  const resolve = vi.fn();
  const log = vi.fn();
  const h = effectHarness(
    send,
    undefined,
    [],
    { resolve },
    {},
    {
      http: createPreviewHTTPService((request) => requests.push(request)),
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
      log,
      emit: { send: () => {}, available: true },
    },
  );
  try {
    const outcome = await h.run([
      { '@expr/from_rows': [{ id: 1 }] },
      {
        '@expr/http': {
          method: 'POST',
          url: 'https://example.com/private-token?key=hidden',
          headers: { 'x-api-key': 'hidden' },
          authentication: { bearer: { '@expr/secret': '@frames/token.secret.json' } },
          body: { text: 'hidden' },
        },
      },
      { '@expr/log': { message: 'Must not run' } },
    ]);
    assert(
      'previewed' in outcome,
      JSON.stringify(outcome, ['failed', 'error', 'message', 'cause', 'previewed', 'completed']),
    );
    expect({
      step: outcome.previewed.stepIndex,
      checkpoints: outcome.previewed.outputs.length,
      requests,
    }).toEqual({
      step: 1,
      checkpoints: 1,
      requests: [
        {
          method: 'POST',
          origin: 'https://example.com',
          headerNames: ['content-type', 'x-api-key'],
          bodyBytes: 6,
          authentication: { scheme: 'bearer', secret: '@frames/token.secret.json' },
          runId: 'test',
          stepIndex: 1,
        },
      ],
    });
    expect([send.mock.calls, resolve.mock.calls, log.mock.calls]).toEqual([[], [], []]);
  } finally {
    h.controller.abort();
  }
});

test('preview still reports invalid requests as failures', async () => {
  const report = vi.fn();
  const h = effectHarness(
    null,
    undefined,
    [],
    null,
    {},
    {
      http: createPreviewHTTPService(report),
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
      log: () => {},
      emit: { send: () => {}, available: true },
    },
  );
  try {
    const outcome = await h.run([
      { '@expr/from_rows': [{}] },
      { '@expr/http': { url: 'invalid' } },
    ]);
    expect({ failed: 'failed' in outcome, captured: report.mock.calls }).toEqual({
      failed: true,
      captured: [],
    });
  } finally {
    h.controller.abort();
  }
});

test('preview signals remain distinct from mixed failures through engine wrappers', () => {
  expect([
    PreviewStop.is(new Error('wrapper', { cause: new PreviewStop() })),
    PreviewStop.is(new AggregateError([new PreviewStop(), new Error('failure')])),
  ]).toEqual([true, false]);
});
