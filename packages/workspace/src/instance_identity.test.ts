import { expect, it } from 'vitest';
import { parseInstanceIdentity } from './instance_identity.ts';
import { InvalidInstanceIdentityError } from './instance_identity_errors.ts';

it('reads the identity from a persisted document', () => {
  expect(parseInstanceIdentity('{"instance_id":"quiet-cedar-123"}', 'instance.json')).toBe(
    'quiet-cedar-123',
  );
});

it.each(['{', 'null', '{}', '{"instance_id":123}', '{"instance_id":"invalid/name"}'])(
  'rejects malformed identity %s',
  (content) => {
    expect(() => parseInstanceIdentity(content, 'instance.json')).toThrow(
      InvalidInstanceIdentityError,
    );
  },
);
