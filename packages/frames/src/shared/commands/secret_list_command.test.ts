import { afterEach, beforeEach, expect, it } from 'vitest';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import type {
  CredentialClient,
  CredentialDeclaration,
} from '@noemata/secrets/shared/credential_client.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import type { ListOptions } from '@noemata/frames-schema/commands/list_specs.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { listSecrets } from './secret_list_command.ts';

const FILES = {
  '@frames/slack.secret.json': { source: { managed: { revision: 'r2' } } },
  '@frames/.local/pager.secret.json': { source: { managed: { revision: 'r1' } } },
  '@frames/github.secret.json': { source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
  '@frames/rotated.secret.json': { source: { managed: { revision: 'r9' } } },
  '@frames/broken.secret.json': '{ "source": ',
};

let lifetime: AbortController;

beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

async function run(
  statuses: CredentialClient['statuses'],
  args: ListOptions = {},
  files: Record<string, FrameFixtureFile> = FILES,
) {
  const store = (await createFrameFixture(files)).store({
    credentials: statusCredentialClient(statuses),
  });
  const logs: string[] = [];
  const io = createNonInteractiveCommandIO(
    {
      ...SILENT_COMMAND_OUTPUT,
      log: (level, message) => logs.push(`${level}: ${message}`),
    },
    lifetime.signal,
  );
  return { outcome: await listSecrets(store, { args, io, signal: lifetime.signal }), logs };
}

it('checks all declarations in one call, and reports invalid declarations', async () => {
  const calls: (readonly CredentialDeclaration[])[] = [];
  const statuses: Record<string, CredentialAvailability> = {
    '@frames/.local/pager.secret.json': 'unavailable',
    '@frames/rotated.secret.json': 'deleted',
    '@frames/slack.secret.json': 'available',
    '@frames/github.secret.json': 'missing',
  };
  const { outcome, logs } = await run(async (declarations) => {
    calls.push(declarations);
    return declarations.map((declaration) => statuses[declaration.path]!);
  });
  expect({ outcome, logs, calls }).toMatchObject({
    outcome: {
      entries: [
        {
          Ref: '@frames/.local/pager.secret.json',
          Name: 'pager',
          Path: '@frames/.local/pager.secret.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: true,
          Description: null,
          Source: 'managed',
          Revision: 'r1',
          Env: null,
          Status: 'unavailable',
          Error: null,
        },
        {
          Ref: '@frames/broken.secret.json',
          Name: 'broken',
          Source: null,
          Status: null,
          Error: expect.any(String),
        },
        {
          Path: '@frames/github.secret.json',
          Local: false,
          Source: 'env',
          Revision: null,
          Env: 'NOEMATA_SECRET_GITHUB',
          Status: 'missing',
        },
        { Path: '@frames/rotated.secret.json', Revision: 'r9', Status: 'deleted' },
        { Path: '@frames/slack.secret.json', Revision: 'r2', Status: 'available' },
      ],
    },
    logs: [
      'info: @frames/.local/pager.secret.json (local), revision r1: unavailable.',
      'info: @frames/github.secret.json (shared), environment variable NOEMATA_SECRET_GITHUB: missing.',
      'info: @frames/rotated.secret.json (shared), revision r9: deleted.',
      'info: @frames/slack.secret.json (shared), revision r2: available.',
      expect.stringMatching(/^error: @frames\/broken\.secret\.json: /),
    ],
    calls: [
      expect.arrayContaining([
        { path: '@frames/.local/pager.secret.json', source: { managed: { revision: 'r1' } } },
        { path: '@frames/github.secret.json', source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
        { path: '@frames/rotated.secret.json', source: { managed: { revision: 'r9' } } },
        { path: '@frames/slack.secret.json', source: { managed: { revision: 'r2' } } },
      ]),
    ],
  });
});

it('reports each declaration without the cause when the statuses cannot be read', async () => {
  const { outcome } = await run(async () => {
    throw new Error('raw record');
  });
  const unread = 'The credential status could not be read.';
  expect(
    outcome.entries.map((entry) => [entry.Path, entry.Source, entry.Status, entry.Error]),
  ).toEqual([
    ['@frames/.local/pager.secret.json', 'managed', null, unread],
    ['@frames/broken.secret.json', null, null, expect.any(String)],
    ['@frames/github.secret.json', 'env', null, unread],
    ['@frames/rotated.secret.json', 'managed', null, unread],
    ['@frames/slack.secret.json', 'managed', null, unread],
  ]);
});

it('lists only the declarations that the path option selects', async () => {
  const { outcome } = await run(async (declarations) => declarations.map(() => 'missing'), {
    paths: ['@frames/slack.secret.json'],
  });
  expect(outcome.entries.map((entry) => [entry.Path, entry.Status])).toEqual([
    ['@frames/slack.secret.json', 'missing'],
  ]);
});

it('reports an invalid declaration without quoting its contents', async () => {
  const pasted = 'sk-pasted-credential';
  const { outcome, logs } = await run(
    async (declarations) => declarations.map(() => 'available'),
    {},
    {
      '@frames/pasted.secret.json': JSON.stringify({
        source: { managed: { revision: 'r1', value: pasted } },
      }),
      '@frames/unparsed.secret.json': `{ "source": { "managed": { "revision": "${pasted}"`,
    },
  );
  expect(JSON.stringify({ outcome, logs })).not.toContain(pasted);
  expect(
    outcome.entries.filter((entry) => entry.Error !== null).map((entry) => entry.Path),
  ).toEqual(['@frames/pasted.secret.json', '@frames/unparsed.secret.json']);
});

it('aborts the status read and rejects when the command is cancelled', async () => {
  const command = new AbortController();
  let read: AbortSignal | null = null;
  const store = (await createFrameFixture(FILES)).store({
    credentials: statusCredentialClient(
      (_declarations, signal) =>
        new Promise((_resolve, reject) => {
          read = signal;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    ),
  });
  const io = createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, command.signal);
  const listing = listSecrets(store, { args: {}, io, signal: command.signal });
  await expect.poll(() => read).not.toBeNull();
  command.abort();
  await expect(listing).rejects.toThrow(/abort/i);
  expect(read!.aborted).toBe(true);
});

it('aborts the status read signal once the read fails', async () => {
  let read: AbortSignal | null = null;
  await run(async (_declarations, signal) => {
    read = signal;
    throw new Error('one batch failed');
  });
  expect(read!.aborted).toBe(true);
});
