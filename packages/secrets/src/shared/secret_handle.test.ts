import { expect, it } from 'vitest';
import { SecretHandle } from './secret_handle.ts';
import { SecretHandleError } from './secret_handle_error.ts';

it('contains only a normalized path and rejects plaintext conversion', () => {
  const handle = new SecretHandle('@frames/team/../token.secret.json');
  expect({
    path: handle.path,
    isHandle: SecretHandle.is(handle),
    keys: Object.keys(handle),
  }).toEqual({
    path: '@frames/token.secret.json',
    isHandle: true,
    keys: [],
  });
  expect(() => String(handle)).toThrow(SecretHandleError);
  expect(() => JSON.stringify({ credential: handle })).toThrow(SecretHandleError);
});
