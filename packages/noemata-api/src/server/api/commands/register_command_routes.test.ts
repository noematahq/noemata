import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CommandSpec } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { CommandRegistry, type CommandHostRegistry } from '@noemata/commands/command_registry.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import { readServerSentEvents } from '@noemata/api-client/server_sent_events.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { Table } from '@noemata/table/table.ts';
import { base64ToUint8Array } from '@noemata/std/base64.ts';
import { tableFromIPCBytes } from '@noemata/table/table_ipc.ts';
import { ts } from '@noemata/tinyschema';
import type { AuthenticatedAPI } from '../auth/auth_context.ts';
import { registerCommandRoutes } from './register_command_routes.ts';
import type { ServerCommandHost } from './server_commands.ts';

type CapturedHandler = (request: unknown, response: unknown) => Promise<unknown>;

const NO_OPTIONS = ts.object({}, { additionalProperties: false });

const STEP_SPEC: CommandSpec<'step', Record<string, never>, null, { phase: string }> = {
  name: 'step',
  title: 'Step',
  description: 'Emits a phase.',
  help: () => '',
  options: NO_OPTIONS,
  json: ts.null(),
  events: ts.robject({ phase: ts.string() }),
};

const WAIT_SPEC: CommandSpec<'wait', Record<string, never>, null> = {
  name: 'wait',
  title: 'Wait',
  description: 'Waits until the test releases it.',
  help: () => '',
  options: NO_OPTIONS,
  json: ts.null(),
};

const FAIL_SPEC: CommandSpec<'fail', { status?: number }, null> = {
  name: 'fail',
  title: 'Fail',
  description: 'Fails.',
  help: () => '',
  options: ts.object({ status: ts.number() }, { additionalProperties: false }),
  json: ts.null(),
};

const COUNT_SPEC: CommandSpec<'count', { fail?: boolean }, { count: number }, never, true> = {
  name: 'count',
  title: 'Count',
  description: 'Counts rows.',
  help: () => '',
  options: ts.object({ fail: ts.boolean() }, { additionalProperties: false }),
  json: ts.robject({ count: ts.number() }),
  arrow: true,
};

let lifetime: AbortController;
let disconnect: AbortController;
let handlers: Map<string, CapturedHandler>;
let release: () => void;
/** Resolves when `wait` starts and provides its completion promise. */
let started: PromiseWithResolvers<{ waited: Promise<'finished' | 'aborted'> }>;

beforeEach(() => {
  lifetime = new AbortController();
  disconnect = new AbortController();
  started = Promise.withResolvers();
  handlers = captureHandlers();
});
afterEach(() => {
  disconnect.abort();
  lifetime.abort();
});

const testCommands: CommandHostRegistry<ServerCommandHost> = new CommandRegistry<
  {},
  ServerCommandHost
>()
  .registerCommand(STEP_SPEC, async () => ({
    json: async ({ emit }) => {
      emit({ phase: 'validated' });
      return null;
    },
  }))
  .registerCommand(WAIT_SPEC, async () => ({
    json: async ({ signal }) => {
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const waited = Promise.race([
        released.then(() => 'finished' as const),
        new Promise<'aborted'>((resolve) =>
          signal.addEventListener('abort', () => resolve('aborted'), { once: true }),
        ),
      ]);
      started.resolve({ waited });
      await waited;
      return null;
    },
  }))
  .registerCommand(COUNT_SPEC, async () => ({
    json: async () => ({ count: 2 }),
    arrow: async ({ args, io }) => {
      io.progress('Counting').stop('Counted');
      if (args.fail === true) {
        throw new CommandFailedError('The draft changed.', { statusCode: 409 });
      }
      return Table.fromArrays({ n: [1, 2] });
    },
  }))
  .registerCommand(FAIL_SPEC, async () => ({
    json: async ({ args }) => {
      throw new CommandFailedError(
        'The draft changed.',
        args.status === undefined ? {} : { statusCode: args.status },
      );
    },
  }));

/** Registers the routes against a fake API that records each handler by path. */
function captureHandlers(): Map<string, CapturedHandler> {
  const handlers = new Map<string, CapturedHandler>();
  const api = {
    post(path: string, _opts: unknown, handler: CapturedHandler) {
      handlers.set(path, handler);
    },
  } as unknown as AuthenticatedAPI;
  const fileLayers: APIRequestFileLayerFactory = {
    layersFor: async () => {
      throw new Error('The test commands open no store');
    },
    diskDraft: async () => {
      throw new Error('The test commands open no store');
    },
  };
  registerCommandRoutes(api, {
    commands: testCommands,
    fileLayers,
    resourceChecks: () => Promise.reject(new Error('The test commands plan no publication')),
    lifetime: lifetime.signal,
  });
  return handlers;
}

/** Calls the route of `path` and returns the stream of its response. */
async function post(path: string, body: unknown): Promise<Readable> {
  const handler = handlers.get(path);
  if (handler === undefined) {
    throw new Error(`No route at ${path}`);
  }
  const request = {
    context: { signal: disconnect.signal, logger: { error: () => {} } },
    headers: {},
    params: { body },
  };
  const response = { reply: () => ({ eventStream: (stream: Readable) => stream }) };
  return (await handler(request, response)) as Readable;
}

/** Calls the route of `path` with `Accept: application/vnd.apache.arrow.stream` and decodes the table. */
async function postArrow(path: string, body: unknown): Promise<Record<string, unknown>[]> {
  const handler = handlers.get(path)!;
  const request = {
    context: { signal: disconnect.signal, logger: { error: () => {} } },
    headers: { accept: 'application/vnd.apache.arrow.stream' },
    params: { body },
  };
  const response = { reply: () => ({ arrow: (bytes: Uint8Array) => bytes }) };
  const bytes = (await handler(request, response)) as Uint8Array;
  return [...tableFromIPCBytes(bytes)].map((row) => ({ ...row }));
}

async function eventsOf(stream: Readable): Promise<CommandEventDTO[]> {
  const events: CommandEventDTO[] = [];
  for await (const event of readServerSentEvents<CommandEventDTO>(Readable.toWeb(stream))) {
    events.push(event);
  }
  return events;
}

/** Decodes the rows of an `outcome` event's base64 Arrow table. */
function arrowRowsOf(event: CommandEventDTO | undefined): Record<string, unknown>[] {
  if (event === undefined || !('outcome' in event) || !('arrow' in event.outcome)) {
    throw new Error(`Expected an Arrow outcome, received ${JSON.stringify(event)}`);
  }
  return [...tableFromIPCBytes(base64ToUint8Array(event.outcome.arrow))].map((row) => ({ ...row }));
}

it('streams the structured events that a command emits before its outcome', async () => {
  expect(await eventsOf(await post('/internal/commands/step', { args: {} }))).toEqual([
    { event: { phase: 'validated' } },
    { outcome: { json: null } },
  ]);
});

it('stops a command when its client disconnects', async () => {
  const stream = await post('/internal/commands/wait', { args: {} });
  const { waited } = await started.promise;
  disconnect.abort();
  expect({ events: await eventsOf(stream), command: await waited }).toEqual({
    events: [],
    command: 'aborted',
  });
});

it('keeps a command running after its client disconnects with continue_on_disconnect', async () => {
  const stream = await post('/internal/commands/wait', {
    continue_on_disconnect: true,
    args: {},
  });
  const { waited } = await started.promise;
  disconnect.abort();
  const events = await eventsOf(stream);
  release();
  expect({ events, command: await waited }).toEqual({ events: [], command: 'finished' });
});

it('reports a command failure with its status code, or 400 without one', async () => {
  expect({
    conflict: await eventsOf(await post('/internal/commands/fail', { args: { status: 409 } })),
    plain: await eventsOf(await post('/internal/commands/fail', { args: {} })),
  }).toEqual({
    conflict: [{ failed: { code: 'conflict', status_code: 409, message: 'The draft changed.' } }],
    plain: [{ failed: { code: 'bad_request', status_code: 400, message: 'The draft changed.' } }],
  });
});

it('fails with a bad request for arguments that do not match the options', async () => {
  const events = await eventsOf(await post('/internal/commands/fail', { args: { status: 'x' } }));
  expect(events).toEqual([
    {
      failed: {
        code: 'bad_request',
        status_code: 400,
        message: expect.stringContaining('Arguments of "fail" do not match its options'),
      },
    },
  ]);
});

it('answers a request that accepts Arrow with the table of the command', async () => {
  expect(await postArrow('/internal/commands/count', { args: {} })).toEqual([{ n: 1 }, { n: 2 }]);
});

it('answers an Arrow request with the status of a failure, or 400 for a command without a table', async () => {
  const failure = (path: string, args: unknown) =>
    postArrow(path, { args }).then(
      () => null,
      (error: unknown) => {
        const { statusCode, message } = error as { statusCode?: number; message: string };
        return { statusCode, message };
      },
    );
  expect({
    failed: await failure('/internal/commands/count', { fail: true }),
    noTable: await failure('/internal/commands/step', {}),
  }).toEqual({
    failed: { statusCode: 409, message: 'The draft changed.' },
    noTable: { statusCode: 400, message: '"step" has no arrow result' },
  });
});

it('streams progress and the base64 Arrow table of a command run with result_format arrow', async () => {
  const events = await eventsOf(
    await post('/internal/commands/count', { result_format: 'arrow', args: {} }),
  );
  expect({ events: events.slice(0, -1), rows: arrowRowsOf(events.at(-1)) }).toEqual({
    events: [
      { progress: { id: 1, message: 'Counting', total: null } },
      { progress_done: { id: 1, message: 'Counted' } },
    ],
    rows: [{ n: 1 }, { n: 2 }],
  });
});

it('rejects result_format on a request that accepts an Arrow stream', async () => {
  await expect(
    postArrow('/internal/commands/count', { result_format: 'arrow', args: {} }),
  ).rejects.toMatchObject({
    statusCode: 400,
    message:
      'result_format applies only to event-stream requests; omit it when accepting application/vnd.apache.arrow.stream',
  });
});
