import { afterEach, expect, it } from 'vitest';
import { SecretResolutionError } from '../shared/secret_resolution_error.ts';
import { EnvironmentSecretResolver } from './environment_secret_resolver.ts';
import { fixedSecretEnvironment } from './secret_environment.ts';

const lifetimes = new Set<AbortController>();
function lifetime(): AbortSignal {
  const controller = new AbortController();
  lifetimes.add(controller);
  return controller.signal;
}
afterEach(() => {
  for (const controller of lifetimes) {
    controller.abort();
  }
  lifetimes.clear();
});

it('returns exact values without serializing credentials', async () => {
  const environment = { NOEMATA_SECRET_TOKEN: '  sensitive\nvalue  ' };
  const resolver = new EnvironmentSecretResolver(fixedSecretEnvironment(environment));
  environment.NOEMATA_SECRET_TOKEN = 'replacement';
  expect(
    await resolver.resolve(
      '@frames/token.secret.json',
      { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
      lifetime(),
    ),
  ).toBe('  sensitive\nvalue  ');
  expect(JSON.stringify(resolver)).toBe('{}');
});

it.each([
  'NOEMATA_ENCRYPTION_SERVER_KEY',
  'NOEMATA_ENCRYPTION_CREDENTIAL_KEY',
  'NOEMATA_SECRET_',
  'NOEMATA_SECRET_TOKEN\n',
  'OTHER_TOKEN',
])('rejects forbidden environment names at runtime: %s', async (name) => {
  const resolver = new EnvironmentSecretResolver(fixedSecretEnvironment({ [name]: 'sensitive' }));
  await expect(
    resolver.resolve('@frames/token.secret.json', { source: { env: { name } } }, lifetime()),
  ).rejects.toMatchObject({
    reason: 'forbidden_env',
  });
});

it.each([undefined, ''])(
  'rejects missing or empty credentials without falling back',
  async (value) => {
    const resolver = new EnvironmentSecretResolver(
      fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: value }),
    );
    await expect(
      resolver.resolve(
        '@frames/token.secret.json',
        { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
        lifetime(),
      ),
    ).rejects.toMatchObject({ reason: 'missing_env' });
  },
);

it('rejects managed sources without environment fallback', async () => {
  const resolver = new EnvironmentSecretResolver(
    fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: 'sensitive' }),
  );
  await expect(
    resolver.resolve(
      '@frames/token.secret.json',
      { source: { managed: { revision: 'r1' } } },
      lifetime(),
    ),
  ).rejects.toSatisfy(SecretResolutionError.is);
});

it('honors cancellation before credential lookup', async () => {
  const resolver = new EnvironmentSecretResolver(
    fixedSecretEnvironment({ NOEMATA_SECRET_TOKEN: 'sensitive' }),
  );
  await expect(
    resolver.resolve(
      '@frames/token.secret.json',
      { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
