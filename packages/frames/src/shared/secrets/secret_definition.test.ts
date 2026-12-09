import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { secretDefinitionSchema } from '@noemata/frames-schema/secrets/secret_definition.ts';

const validator = createValidatorFromSchema(secretDefinitionSchema);

it('requires a managed revision and rejects credential values and unknown backends', () => {
  expect(
    [
      { source: { managed: { revision: 'r2' } } },
      {},
      { source: { managed: {} } },
      { source: { managed: { revision: '' } } },
      { source: { managed: { revision: '../r2' } } },
      { source: { vault: { revision: 'r2' } } },
      { source: { managed: { revision: 'r2', value: 'token' } } },
    ].map((value) => validator.validate(value).valid),
  ).toEqual([true, false, false, false, false, false, false]);
});

it.each(['r1\n', 'r'.repeat(129), 'r1/next'])(
  'rejects invalid revision identifiers',
  (revision) => {
    expect(validator.validate({ source: { managed: { revision } } }).valid).toBe(false);
  },
);

it('accepts only explicitly exposed environment sources', () => {
  expect(
    [
      { env: { name: 'NOEMATA_SECRET_SLACK_TOKEN' } },
      { env: { name: 'SLACK_TOKEN' } },
      { env: { name: 'NOEMATA_ENCRYPTION_CREDENTIAL_KEY' } },
      { env: { name: 'NOEMATA_SECRET_' } },
      { env: { name: 'NOEMATA_SECRET_TOKEN\n' } },
      { env: { name: 'NOEMATA_SECRET_TOKEN', revision: 'r1' } },
      { env: { name: 'NOEMATA_SECRET_TOKEN' }, managed: { revision: 'r1' } },
    ].map((source) => validator.validate({ source }).valid),
  ).toEqual([true, false, false, false, false, false, false]);
});
