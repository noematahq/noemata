// @vitest-environment happy-dom
import ky from 'ky';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@noemata/api-client/create_client.ts';
import type { CommandSpec } from '@noemata/commands/command.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { Table } from '@noemata/table/table.ts';
import { uint8ArrayToBase64 } from '@noemata/std/base64.ts';
import { tableToIPCBytes } from '@noemata/table/table_ipc.ts';
import { ts } from '@noemata/tinyschema';
import { eventStreamResponse } from '../testing/event_stream_response.ts';
import { createServerCommand } from './server_command.ts';

const STEP_SPEC: CommandSpec<
  ['demo', 'step'],
  { name: string },
  { greeting: string },
  { phase: string }
> = {
  name: ['demo', 'step'],
  title: 'Step',
  description: 'Greets in phases.',
  help: () => '',
  options: ts.robject({ name: ts.string() }, { additionalProperties: false }),
  json: ts.robject({ greeting: ts.string() }),
  events: ts.robject({ phase: ts.string() }),
};

const COUNT_SPEC: CommandSpec<['demo', 'count'], Record<string, never>, null, never, true> = {
  name: ['demo', 'count'],
  title: 'Count',
  description: 'Counts rows.',
  help: () => '',
  options: ts.object({}, { additionalProperties: false }),
  json: ts.null(),
  arrow: true,
};

let lifetime: AbortController;
let requests: unknown[];

beforeEach(() => {
  lifetime = new AbortController();
  requests = [];
});
afterEach(() => {
  lifetime.abort();
  vi.unstubAllGlobals();
});

/** Answers each request with `events` as a server-sent event stream. */
function serve(events: readonly unknown[]) {
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push({ path: new URL(request.url).pathname, body: await request.json() });
    return eventStreamResponse(events);
  });
}

async function run() {
  const output: unknown[] = [];
  const emitted: unknown[] = [];
  const command = createServerCommand(createClient<APISpec>(ky.create()), STEP_SPEC);
  const outcome = await command.json({
    args: { name: 'Ada' },
    signal: lifetime.signal,
    host: null,
    emit: (event) => emitted.push(event),
    io: createNonInteractiveCommandIO(
      {
        intro: (title) => output.push({ intro: title }),
        outro: (message) => output.push({ outro: message }),
        note: (message, title) => output.push({ note: [message, title] }),
        log: (level, message) => output.push({ log: [level, message] }),
        progress: (message, options) => {
          output.push({ progress: [message, options] });
          return {
            update: (current, update) => output.push({ updated: [current, update] }),
            stop: (closing) => output.push({ stopped: closing }),
          };
        },
      },
      lifetime.signal,
    ),
  });
  return { outcome, output, emitted };
}

it('posts the arguments to the command route and forwards its output, events, and outcome', async () => {
  serve([
    { intro: { title: 'Greet' } },
    { log: { level: 'info', message: 'Starting' } },
    { note: { title: 'Guest', message: 'Ada' } },
    { progress: { id: 1, message: 'Greeting', total: null } },
    { progress_update: { id: 1, current: 1, total: 2, message: 'Greeting Ada' } },
    { event: { phase: 'validated' } },
    { progress_done: { id: 1, message: 'Greeted' } },
    { outro: { message: 'Done.' } },
    { outcome: { json: { greeting: 'Hello, Ada!' } } },
  ] satisfies CommandEventDTO[]);
  expect({ ...(await run()), requests }).toEqual({
    outcome: { greeting: 'Hello, Ada!' },
    output: [
      { intro: 'Greet' },
      { log: ['info', 'Starting'] },
      { note: ['Ada', 'Guest'] },
      { progress: ['Greeting', {}] },
      { updated: [1, { total: 2, message: 'Greeting Ada' }] },
      { stopped: 'Greeted' },
      { outro: 'Done.' },
    ],
    emitted: [{ phase: 'validated' }],
    requests: [
      {
        path: '/internal/commands/demo/step',
        body: { result_format: 'json', args: { name: 'Ada' } },
      },
    ],
  });
});

it('throws a command failure with the status code of a failed event', async () => {
  serve([
    { failed: { code: 'conflict', status_code: 409, message: 'The draft changed.' } },
  ] satisfies CommandEventDTO[]);
  await expect(run()).rejects.toMatchObject({
    name: 'CommandFailedError',
    message: 'The draft changed.',
    statusCode: 409,
  });
});

it('fails for a result that does not match the spec, and for a stream without an outcome', async () => {
  serve([{ outcome: { json: { greeting: 1 } } }]);
  const invalid = await run().catch((error: unknown) => error);
  serve([{ log: { level: 'info', message: 'Starting' } }] satisfies CommandEventDTO[]);
  const incomplete = await run().catch((error: unknown) => error);
  expect({ invalid, incomplete }).toMatchObject({
    invalid: { message: 'The server sent a result that does not match the schema of Step.' },
    incomplete: { message: 'The server closed the connection before the command finished.' },
  });
});

describe('the arrow function', () => {
  /** Runs `demo/count` as Arrow and returns its rows or error, with the progress output. */
  async function runArrow() {
    const output: unknown[] = [];
    const command = createServerCommand(createClient<APISpec>(ky.create()), COUNT_SPEC);
    const table = await command
      .arrow({
        args: {},
        signal: lifetime.signal,
        host: null,
        emit: () => {},
        io: createNonInteractiveCommandIO(
          {
            ...SILENT_COMMAND_OUTPUT,
            progress: (message) => {
              output.push({ progress: message });
              return {
                update: (current) => output.push({ updated: current }),
                stop: (closing) => output.push({ stopped: closing }),
              };
            },
          },
          lifetime.signal,
        ),
      })
      .then(
        (result) => ({ rows: [...result].map((row) => ({ ...row })) }),
        (error: unknown) => ({ error }),
      );
    return { ...table, output, requests };
  }

  it('requests the Arrow format, forwards progress, and decodes the table', async () => {
    serve([
      { progress: { id: 1, message: 'Counting', total: 2 } },
      { progress_update: { id: 1, current: 2, total: 2, message: 'Counting' } },
      { progress_done: { id: 1, message: 'Counted' } },
      {
        outcome: {
          arrow: uint8ArrayToBase64(tableToIPCBytes(Table.fromArrays({ n: [1, 2] }))),
        },
      },
    ] satisfies CommandEventDTO[]);
    expect(await runArrow()).toEqual({
      rows: [{ n: 1 }, { n: 2 }],
      output: [{ progress: 'Counting' }, { updated: 2 }, { stopped: 'Counted' }],
      requests: [
        { path: '/internal/commands/demo/count', body: { result_format: 'arrow', args: {} } },
      ],
    });
  });

  it('throws a command failure for a failed event, and fails for a JSON outcome', async () => {
    serve([
      { failed: { code: 'conflict', status_code: 409, message: 'The draft changed.' } },
    ] satisfies CommandEventDTO[]);
    const failed = await runArrow();
    serve([{ outcome: { json: null } }] satisfies CommandEventDTO[]);
    const json = await runArrow();
    expect({ failed, json }).toMatchObject({
      failed: {
        error: { name: 'CommandFailedError', message: 'The draft changed.', statusCode: 409 },
      },
      json: {
        error: { message: 'The server sent a result that does not match the schema of Count.' },
      },
    });
  });
});
