import { BehaviorSubject } from 'rxjs';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import { Table } from '@noemata/table/table.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { HTTPRequest } from '@noemata/frames-schema/effects/http_schema.ts';
import { decodeStepValue } from '../workflows/runtime/step_value_codec.ts';
import { expectTable } from '../values/lift.ts';
import { effectHarness } from './testing/effect_harness.ts';
import type { HTTPTransport } from './http_transport.ts';

const harnesses: ReturnType<typeof effectHarness>[] = [];
function harness(transport: HTTPTransport | null) {
  const value = effectHarness(transport);
  harnesses.push(value);
  return value;
}
afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.controller.abort();
  }
});
const from = { '@expr/from_rows': [{ id: 1 }] };
const request = {
  url: 'https://example.com/action',
  method: 'POST',
  body: { json: { action: 'notify' } },
} satisfies HTTPRequest;

describe('HTTP compiler', () => {
  it('executes once, returns a typed response, and skips a checkpointed request on resume', async () => {
    const send = vi.fn<HTTPTransport>(async (req) => {
      expect({
        url: req.url,
        method: req.method,
        body: req.body,
        headers: [...req.headers],
        redirect: req.redirect,
        credentials: req.credentials,
      }).toEqual({
        url: 'https://example.com/action',
        method: 'POST',
        body: '{"action":"notify"}',
        headers: [['content-type', 'application/json']],
        redirect: 'error',
        credentials: 'omit',
      });
      return new Response('{"ok":true}', {
        headers: { 'Content-Type': 'Application/JSON; charset=utf-8' },
      });
    });
    const h = harness(send);
    const steps: WorkflowStepsInput = [from, { '@expr/http': request }];
    const result = await h.run(steps);
    assert('completed' in result);
    const output = expectTable(decodeStepValue(result.completed.outputs[1]));
    expect(output.toRecords()).toEqual([
      {
        status: 200,
        headers: { 'content-type': ['Application/JSON; charset=utf-8'] },
        body: { ok: true },
      },
    ]);
    expect(output.columnMeta.body).toMatchObject({ codec: 'json' });
    const resumed = await h.run(steps, result.completed.outputs);
    expect('completed' in resumed).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('accepts standalone input and evaluates request expressions', async () => {
    const send = vi.fn<HTTPTransport>(async (req) => {
      expect(req.url).toBe('https://example.com/action');
      expect(req.body).toBe('hello');
      expect(req.headers.get('x-test')).toBe('value');
      return new Response(null, { status: 204 });
    });
    const h = harness(send);
    const result = await h.run([
      {
        '@expr/http': {
          from,
          url: { '@expr/literal': request.url },
          method: 'POST',
          headers: { 'x-test': { '@expr/literal': 'value' } },
          body: { text: { '@expr/literal': 'hello' } },
        },
      },
    ]);
    assert('completed' in result);
    expect(expectTable(decodeStepValue(result.completed.outputs[0])).toRecords()).toEqual([
      { status: 204, headers: {}, body: null },
    ]);
  });

  it.each([null, 'authentication'] as const)(
    'denies unavailable capabilities before sending: %s',
    async (mode) => {
      const send = vi.fn<HTTPTransport>(async () => new Response('{}'));
      const h = harness(mode === null ? null : send);
      const result = await h.run([
        from,
        {
          '@expr/http': {
            ...request,
            ...(mode ? { authentication: { bearer: { '@expr/literal': 'do-not-send' } } } : {}),
          },
        },
      ]);
      expect('failed' in result).toBe(true);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('does not resend when its source changes during a request', async () => {
    const source = new BehaviorSubject(Table.fromArrays({ id: [1] }));
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    const send = vi.fn<HTTPTransport>(async () => {
      started.resolve();
      return response.promise;
    });
    const h = harness(send);
    try {
      const running = h.run([{ '@expr/http': { from: asExpression(source), ...request } }]);
      await started.promise;
      source.next(Table.fromArrays({ id: [2] }));
      response.resolve(new Response('done'));
      expect('completed' in (await running)).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      source.complete();
    }
  });

  it('cancels transport with the run lifetime', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const h = harness(async (_req, signal) => {
      started.resolve(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    });
    const running = h.run([from, { '@expr/http': request }]);
    const signal = await started.promise;
    h.controller.abort();
    await running;
    expect(signal.aborted).toBe(true);
  });
});
