import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { checkCredentials, credentialProblem } from './credential_check.ts';
import { CredentialCheckError } from './credential_check_error.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const MANAGED = { path: '@frames/slack.secret.json', source: { managed: { revision: 'r1' } } };
const ENV = {
  path: '@frames/github.secret.json',
  source: { env: { name: 'NOEMATA_SECRET_GITHUB' } },
};

it('describes each status and reports the problems that a command stops on', async () => {
  const statuses: CredentialAvailability[] = ['available', 'missing', 'deleted', 'unavailable'];
  const problems = await Promise.all(
    statuses.map(async (status) => {
      const checks = await checkCredentials(
        statusCredentialClient(async (declarations) => declarations.map(() => status)),
        [MANAGED, ENV],
        lifetime.signal,
      );
      return {
        status,
        lines: checks.map(({ line }) => line),
        connector: checks.map((check) => credentialProblem(check, ['missing', 'deleted'])),
        test: checks.map((check) =>
          credentialProblem(check, ['missing', 'deleted', 'unavailable']),
        ),
      };
    }),
  );
  expect(problems).toEqual([
    {
      status: 'available',
      lines: [
        '@frames/slack.secret.json (shared), revision r1: available.',
        '@frames/github.secret.json (shared), environment variable NOEMATA_SECRET_GITHUB: available.',
      ],
      connector: [null, null],
      test: [null, null],
    },
    {
      status: 'missing',
      lines: expect.any(Array),
      connector: [
        'revision "r1" is missing; import a credential with noemata secret set',
        'the permitted environment variable must be set and nonempty on this host',
      ],
      test: [
        'revision "r1" is missing; import a credential with noemata secret set',
        'the permitted environment variable must be set and nonempty on this host',
      ],
    },
    {
      status: 'deleted',
      lines: expect.any(Array),
      connector: [
        'revision "r1" is deleted; import a credential with noemata secret set',
        expect.any(String),
      ],
      test: [
        'revision "r1" is deleted; import a credential with noemata secret set',
        expect.any(String),
      ],
    },
    {
      status: 'unavailable',
      lines: expect.any(Array),
      connector: [null, null],
      test: [
        'this host has no credential store for the declaration scope',
        'environment-secret access is disabled on this host',
      ],
    },
  ]);
});

it('withholds the cause when the credential stores cannot be read', async () => {
  const failure = checkCredentials(
    statusCredentialClient(async () => {
      throw new Error('backend detail');
    }),
    [MANAGED],
    lifetime.signal,
  );
  await expect(failure).rejects.toSatisfy(CredentialCheckError.is);
  await expect(failure).rejects.not.toThrow('backend detail');
});
