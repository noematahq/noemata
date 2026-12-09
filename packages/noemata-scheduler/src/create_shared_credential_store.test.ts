import { afterEach, expect, it } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { createSharedCredentialStore } from '@noemata/deployment/secrets/create_shared_credential_store.ts';
import { SharedCredentialSetupError } from '@noemata/deployment/secrets/shared_credential_setup_error.ts';

const controllers: AbortController[] = [];
afterEach(() => controllers.splice(0).forEach((controller) => controller.abort()));

it('requires a shared coordinator when the credential key is configured', () => {
  expect(createSharedCredentialStore('deployment', null, null)).toBeNull();
  expect(() => createSharedCredentialStore('deployment', 'ab'.repeat(32), null)).toThrow(
    SharedCredentialSetupError,
  );
});

it('accepts the coordinator interface and uses stable key identities across hosts', async () => {
  const coordinator = temporaryLocalCoordinator();
  const first = createSharedCredentialStore('deployment', 'ab'.repeat(32), coordinator)!;
  const second = createSharedCredentialStore('deployment', 'AB'.repeat(32), coordinator)!;
  const controller = new AbortController();
  controllers.push(controller);
  const reference = { path: '@frames/token.secret.json', revision: 'r1' };
  await first.create(reference, 'private-token', controller.signal);
  expect(await second.read(reference, controller.signal)).toBe('private-token');
});
