import { describe, expect, it } from 'vitest';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type {
  CredentialClient,
  CredentialDeclaration,
} from '@noemata/secrets/shared/credential_client.ts';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import { createFrameFixture, type FrameFixture } from '../testing/frame_fixture.ts';
import { setSecretValue } from './secret_set_command.ts';

const MANAGED = JSON.stringify({ source: { managed: { revision: 'r-selected' } } }, null, 2);
const ENV = JSON.stringify({ source: { env: { name: 'NOEMATA_SECRET_PAGER' } } }, null, 2);

const FILES = {
  '@frames/mine/slack.secret.json': `${MANAGED}\n`,
  '@frames/mine/pager.secret.json': `${ENV}\n`,
  '@frames/mine/broken.secret.json': '{"source":{}}',
};

/** A client that reports `status` for every declaration and records each stored declaration. */
function recordingClient(status: CredentialAvailability) {
  const stored: { declaration: CredentialDeclaration; value: string }[] = [];
  const client: CredentialClient = {
    statuses: async (declarations) => declarations.map(() => status),
    capabilities: async () => ({ managed: { local: 'write', shared: 'write' }, env: 'write' }),
    set: async (declaration, value) => {
      stored.push({ declaration, value });
    },
    delete: async () => {},
  };
  return { client, stored };
}

async function run(
  fixture: FrameFixture,
  client: CredentialClient,
  path: string,
  value = 'hunter2',
) {
  const { signal } = new AbortController();
  const result = await setSecretValue(fixture.store(), fixture.directory, client, {
    args: { path, value },
    signal,
  });
  return { result, text: await fixture.read(path) };
}

describe('setSecretValue', () => {
  it('stores at the selected revision when it has no record, and keeps the declaration', async () => {
    const fixture = await createFrameFixture(FILES);
    const { client, stored } = recordingClient('missing');
    const outcome = await run(fixture, client, '@frames/mine/slack.secret.json');
    expect({ outcome, stored }).toEqual({
      outcome: {
        result: {
          path: '@frames/mine/slack.secret.json',
          source: 'managed',
          revision: 'r-selected',
          env: null,
          written: false,
        },
        text: `${MANAGED}\n`,
      },
      stored: [
        {
          declaration: {
            path: '@frames/mine/slack.secret.json',
            source: { managed: { revision: 'r-selected' } },
          },
          value: 'hunter2',
        },
      ],
    });
  });

  it('stores at a generated revision when the selected one has a record, and rewrites the declaration', async () => {
    const fixture = await createFrameFixture(FILES);
    const { client, stored } = recordingClient('available');
    const outcome = await run(fixture, client, '@frames/mine/slack.secret.json');
    const revision = outcome.result.revision;
    expect({
      ...outcome,
      stored,
      generated: revision?.replace(/^r-[0-9a-f-]{36}$/, 'r-<uuid>'),
    }).toEqual({
      result: {
        path: '@frames/mine/slack.secret.json',
        source: 'managed',
        revision,
        env: null,
        written: true,
      },
      text: `${JSON.stringify({ source: { managed: { revision } } }, null, 2)}\n`,
      stored: [
        {
          declaration: {
            path: '@frames/mine/slack.secret.json',
            source: { managed: { revision } },
          },
          value: 'hunter2',
        },
      ],
      generated: 'r-<uuid>',
    });
  });

  it('stores an environment credential through the client without touching the file', async () => {
    const fixture = await createFrameFixture(FILES);
    const { client, stored } = recordingClient('missing');
    const outcome = await run(fixture, client, '@frames/mine/pager.secret.json');
    expect({ outcome, stored }).toEqual({
      outcome: {
        result: {
          path: '@frames/mine/pager.secret.json',
          source: 'env',
          revision: null,
          env: 'NOEMATA_SECRET_PAGER',
          written: false,
        },
        text: `${ENV}\n`,
      },
      stored: [
        {
          declaration: {
            path: '@frames/mine/pager.secret.json',
            source: { env: { name: 'NOEMATA_SECRET_PAGER' } },
          },
          value: 'hunter2',
        },
      ],
    });
  });

  it('refuses a missing or invalid declaration and a path outside @frames', async () => {
    const fixture = await createFrameFixture(FILES);
    const { client, stored } = recordingClient('missing');
    const attempts = await Promise.allSettled([
      run(fixture, client, '@frames/mine/absent.secret.json'),
      run(fixture, client, '@frames/mine/broken.secret.json'),
      run(fixture, client, '@frames/mine/notes.md'),
    ]);
    expect({
      failures: attempts.map((attempt) =>
        attempt.status === 'rejected' && CommandFailedError.is(attempt.reason)
          ? [attempt.reason.statusCode, attempt.reason.message]
          : attempt,
      ),
      stored,
    }).toEqual({
      failures: [
        [404, '"@frames/mine/absent.secret.json" does not exist. Create it with `secret create`.'],
        [400, '"@frames/mine/broken.secret.json" is not a valid secret declaration.'],
        [
          400,
          'Invalid secret path "@frames/mine/notes.md": expected a .secret.json file inside @frames.',
        ],
      ],
      stored: [],
    });
  });
});
