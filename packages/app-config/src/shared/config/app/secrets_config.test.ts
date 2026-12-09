import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { environmentSecretsEnabled, secretsConfigSchema } from './secrets_config.ts';

it('accepts only the explicit environment grant or no grant', () => {
  const validator = createValidatorFromSchema(secretsConfigSchema);
  expect(
    [{}, { env: {} }, { env: true }, { env: { name: 'TOKEN' } }, { managed: {} }].map(
      (value) => validator.validate(value).valid,
    ),
  ).toEqual([true, true, false, false, false]);
});

it('denies invalid runtime configuration as well as absent grants', () => {
  expect(
    [
      undefined,
      null,
      {},
      { env: undefined },
      { env: false },
      { env: null },
      { env: [] },
      { env: 'yes' },
      { env: { enabled: true } },
      { env: {} },
    ].map(environmentSecretsEnabled),
  ).toEqual([false, false, false, false, false, false, false, false, false, true]);
});
