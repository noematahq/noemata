import { afterEach, expect, it, vi } from 'vitest';
import { serveBrowserWorker } from './browser_worker_protocol.ts';
import type {
  BrowserWorkerControl,
  BrowserWorkerInit,
  BrowserWorkerRequest,
  BrowserWorkerResponse,
} from './browser_worker_protocol.ts';

afterEach(() => vi.unstubAllGlobals());

it('dispatches named handlers and transfers results in the browser protocol', async () => {
  const responses: BrowserWorkerResponse[] = [];
  const scope: {
    onmessage: ((event: { data: BrowserWorkerRequest }) => void) | null;
    postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void;
  } = {
    onmessage: null,
    postMessage(value, transfer) {
      responses.push(structuredClone(value, { transfer }));
    },
  };
  vi.stubGlobal('self', scope);
  const result = new Uint8Array([42]);
  serveBrowserWorker({
    tasks: { echo: () => ({ value: result, transferList: [result.buffer] }) },
    controls: {},
  });
  scope.onmessage!({ data: { id: 1, name: 'echo', value: null } });
  await vi.waitFor(() => expect(responses).toHaveLength(2));
  expect(responses).toEqual([
    { ready: true },
    {
      id: 1,
      result: new Uint8Array([42]),
      timing: { startedAt: expect.any(Number), runMs: expect.any(Number) },
    },
  ]);
  expect(result.byteLength).toBe(0);
  scope.onmessage!({ data: { id: 2, name: 'missing', value: null } });
  await vi.waitFor(() => expect(responses).toHaveLength(3));
  expect(responses[2]).toMatchObject({
    id: 2,
    error: { message: 'Unknown worker handler: missing' },
  });
});

it.each([
  { first: 'an init message', init: true, resources: { id: 7 } },
  { first: 'a task', init: false, resources: null },
])(
  'creates the handlers once from the worker resources when the first message is $first',
  async ({ init, resources }) => {
    const responses: BrowserWorkerResponse[] = [];
    const scope: {
      onmessage: ((event: { data: BrowserWorkerRequest | BrowserWorkerInit }) => void) | null;
      postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void;
    } = {
      onmessage: null,
      postMessage(value) {
        responses.push(value);
      },
    };
    vi.stubGlobal('self', scope);
    const created: unknown[] = [];
    serveBrowserWorker((data) => {
      created.push(data);
      return { tasks: { read: () => ({ value: data, transferList: [] }) }, controls: {} };
    });
    if (init) {
      scope.onmessage!({ data: { resources } });
    }
    scope.onmessage!({ data: { id: 1, name: 'read', value: null } });
    scope.onmessage!({ data: { id: 2, name: 'read', value: null } });
    await vi.waitFor(() => expect(responses).toHaveLength(3));
    expect({
      created,
      results: responses.slice(1).map((response) => 'result' in response && response.result),
    }).toEqual({
      created: [resources],
      results: [resources, resources],
    });
  },
);

it('runs controls in message order, after the task before them has responded, and stops at a control that throws', async () => {
  const responses: BrowserWorkerResponse[] = [];
  const scope: {
    onmessage: ((event: { data: BrowserWorkerRequest | BrowserWorkerControl }) => void) | null;
    postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void;
  } = {
    onmessage: null,
    postMessage(value) {
      responses.push(value);
    },
  };
  vi.stubGlobal('self', scope);
  const log: string[] = [];
  const release = Promise.withResolvers<void>();
  serveBrowserWorker({
    tasks: {
      wait: async (value: string) => {
        log.push(`task ${value}`);
        await release.promise;
        return { value, transferList: [] };
      },
    },
    controls: {
      note: (value: string) => log.push(`control ${value}`),
      fail: () => {
        throw new Error('control failed');
      },
    },
  });
  scope.onmessage!({ data: { control: 'note', value: 'a', id: 0 } });
  scope.onmessage!({ data: { id: 1, name: 'wait', value: 'b' } });
  scope.onmessage!({ data: { control: 'note', value: 'c', id: 1 } });
  scope.onmessage!({ data: { control: 'fail', value: null, id: 2 } });
  scope.onmessage!({ data: { id: 2, name: 'wait', value: 'd' } });
  await vi.waitFor(() => expect(log).toEqual(['control a', 'task b']));
  release.resolve();
  await vi.waitFor(() => expect(responses).toHaveLength(3));
  expect({ log, responses: responses.slice(1) }).toEqual({
    log: ['control a', 'task b', 'control c'],
    responses: [
      { id: 1, result: 'b', timing: expect.any(Object) },
      { controlError: expect.objectContaining({ message: 'control failed' }), control: 2 },
    ],
  });
});
