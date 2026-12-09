import { expect, it } from 'vitest';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { SecretHandle } from '@noemata/secrets/shared/secret_handle.ts';
import { secretParameterNames } from '@noemata/frames-schema/templates/template_parameters.ts';
import { resolveTemplateParameters } from './resolve_template_parameters.ts';
import { checkSecretParameterBindings } from './secret_parameters.ts';

const parameters: JSONSchemaObjectType = {
  type: 'object',
  properties: {
    credential: { type: 'string', format: 'secret' },
    channel: { type: 'string' },
  },
  required: ['credential'],
  additionalProperties: false,
};

it('names secret parameters and accepts only a literal secret reference for them', () => {
  expect(secretParameterNames(parameters)).toEqual(['credential']);
  expect(() =>
    checkSecretParameterBindings(
      parameters,
      { credential: { '@expr/secret': '@frames/token.secret.json' } },
      'Connector',
    ),
  ).not.toThrow();
  for (const value of ['xoxb-plaintext', { '@expr/get': 'token' }, { '@expr/secret': 1 }]) {
    expect(() =>
      checkSecretParameterBindings(parameters, { credential: value }, 'Connector'),
    ).toThrow('is a secret');
  }
});

it('requires a credential handle at invocation and validates the other parameters by schema', () => {
  const handle = new SecretHandle('@frames/token.secret.json');
  expect(resolveTemplateParameters(parameters, { credential: handle }, 'Connector')).toEqual({
    credential: handle,
  });
  expect(() => resolveTemplateParameters(parameters, { credential: 'xoxb' }, 'Connector')).toThrow(
    'must be bound with @expr/secret',
  );
  expect(() =>
    resolveTemplateParameters(parameters, { credential: handle, channel: 1 }, 'Connector'),
  ).toThrow();
});

it('keeps presence and object constraints while a secret stands in for validation', () => {
  const handle = new SecretHandle('@frames/token.secret.json');
  expect(() => resolveTemplateParameters(parameters, {}, 'Connector')).toThrow();
  const atLeastOne: JSONSchemaObjectType = {
    type: 'object',
    properties: { credential: { type: 'string', format: 'secret' } },
    minProperties: 1,
  };
  expect(resolveTemplateParameters(atLeastOne, { credential: handle }, 'Connector')).toEqual({
    credential: handle,
  });
});
