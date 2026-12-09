import { expect, it } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import { CredentialCipher } from '@noemata/secrets/server/credential_cipher.ts';
import { CredentialUnavailableError } from '@noemata/secrets/server/credential_store_errors.ts';
import { fixedSecretEnvironment } from '@noemata/secrets/server/secret_environment.ts';
import { createSecretCapability } from '@noemata/deployment/secrets/create_secret_capability.ts';

it('resolves nothing without an environment or a credential store', () => {
  expect(createSecretCapability(null, null, null)).toBeNull();
});

it('resolves environment declarations from the secret environment', async () => {
  const lifetime = new AbortController();
  try {
    const resolver = createSecretCapability(
      fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: 'test-token' }),
      null,
      null,
    );
    expect(
      await resolver?.resolve(
        '@frames/token.secret.json',
        { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
        lifetime.signal,
      ),
    ).toBe('test-token');
  } finally {
    lifetime.abort();
  }
});

it('routes by source without falling back between managed and environment credentials', async () => {
  const controller = new AbortController();
  try {
    const coordinator = temporaryLocalCoordinator();
    const store = new AtomicCredentialStore(
      'deployment',
      'shared',
      coordinator,
      new CredentialCipher('test', new Map([['test', 'ab'.repeat(32)]])),
    );
    const path = '@frames/token.secret.json';
    await store.create({ path, revision: 'r1' }, 'stored-token', controller.signal);
    const resolver = createSecretCapability(null, store, null)!;
    expect(
      await resolver.resolve(path, { source: { managed: { revision: 'r1' } } }, controller.signal),
    ).toBe('stored-token');
    await expect(
      resolver.resolve(path, { source: { managed: { revision: 'r2' } } }, controller.signal),
    ).rejects.toBeInstanceOf(CredentialUnavailableError);
    await expect(
      resolver.resolve(
        '@frames/other.secret.json',
        { source: { managed: { revision: 'r1' } } },
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(CredentialUnavailableError);
    await expect(
      resolver.resolve(
        path,
        { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'unsupported_source' });
    const both = createSecretCapability(
      fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: 'environment-token' }),
      store,
      null,
    )!;
    expect(
      await both.resolve(
        path,
        { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
        controller.signal,
      ),
    ).toBe('environment-token');
  } finally {
    controller.abort();
  }
});
