import { describe, expect, it } from 'vitest';
import { CredentialCipher, type CredentialIdentity } from './credential_cipher.ts';
import { CredentialEncryptionError } from './credential_encryption_error.ts';

const identity: CredentialIdentity = {
  deployment: 'team',
  scope: 'shared',
  path: '@frames/slack.secret.json',
  revision: 'r1',
};
const keys = new Map([['k1', 'ab'.repeat(32)]]);
const cipher = new CredentialCipher('k1', keys);

describe('CredentialCipher', () => {
  it.each(['', 'token', '🔒\ncredential'])(
    'round trips opaque strings with fresh nonces',
    (value) => {
      const first = cipher.encrypt(identity, value);
      const second = cipher.encrypt(identity, value);
      expect([cipher.decrypt(identity, first), cipher.decrypt(identity, second)]).toEqual([
        value,
        value,
      ]);
      expect(first).not.toBe(second);
    },
  );

  it.each<Partial<CredentialIdentity>>([
    { deployment: 'other' },
    { scope: 'local' },
    { path: '@frames/other.secret.json' },
    { revision: 'r2' },
  ])('rejects substitution across identity fields: %j', (change) => {
    expect(() =>
      cipher.decrypt({ ...identity, ...change }, cipher.encrypt(identity, 'private')),
    ).toThrow(CredentialEncryptionError);
  });

  it('normalizes equivalent paths', () => {
    expect(
      cipher.decrypt(
        { ...identity, path: '@frames/team/../slack.secret.json' },
        cipher.encrypt(identity, 'token'),
      ),
    ).toBe('token');
  });

  it.each(['version', 'key_id', 'nonce', 'ciphertext', 'tag'])('authenticates %s', (field) => {
    const envelope = JSON.parse(cipher.encrypt(identity, 'private'));
    envelope[field] = field === 'version' ? 2 : 'AAAAAAAAAAAAAAAAAAAAAA==';
    expect(() => cipher.decrypt(identity, JSON.stringify(envelope))).toThrow(
      CredentialEncryptionError,
    );
  });

  it('supports retained read keys and re-encryption without changing the revision', () => {
    const rotating = new CredentialCipher('k2', new Map([...keys, ['k2', 'cd'.repeat(32)]]));
    const original = cipher.encrypt(identity, 'token');
    const reencrypted = rotating.encrypt(identity, rotating.decrypt(identity, original));
    const retired = new CredentialCipher('k2', new Map([['k2', 'cd'.repeat(32)]]));
    expect(retired.decrypt(identity, reencrypted)).toBe('token');
    expect(() => retired.decrypt(identity, original)).toThrow(CredentialEncryptionError);
    expect(() =>
      new CredentialCipher('k1', new Map([['k1', 'ef'.repeat(32)]])).decrypt(identity, original),
    ).toThrow(CredentialEncryptionError);
  });

  it.each(['{}', 'private', 'x'.repeat(65537)])(
    'rejects malformed or oversized input without exposing it',
    (input) => {
      expect(() => cipher.decrypt(identity, input)).toThrow(
        'Could not authenticate the encrypted credential. Check the retained credential key and the expected deployment, scope, path, and revision. The record may be invalid or damaged.',
      );
    },
  );

  it('bounds the encoded envelope including base64 overhead', () => {
    expect(() => cipher.encrypt(identity, 'x'.repeat(49000))).not.toThrow();
    expect(() => cipher.encrypt(identity, 'x'.repeat(50000))).toThrow(CredentialEncryptionError);
  });

  it.each(['00'.repeat(32), 'short', 'gg'.repeat(32)])('rejects invalid key material', (key) => {
    expect(() => new CredentialCipher('k1', new Map([['k1', key]]))).toThrow(
      CredentialEncryptionError,
    );
  });

  it('rejects an absent active key', () => {
    expect(() => new CredentialCipher('missing', keys)).toThrow(
      'The active credential key ID is absent',
    );
  });
});

it('authenticates key identifiers even when retained keys have identical bytes', () => {
  const reader = new CredentialCipher('k1', new Map([...keys, ['alias', 'ab'.repeat(32)]]));
  const envelope = JSON.parse(cipher.encrypt(identity, 'token'));
  envelope.key_id = 'alias';
  expect(() => reader.decrypt(identity, JSON.stringify(envelope))).toThrow(
    CredentialEncryptionError,
  );
});

it('rejects truncated, noncanonical, and extended envelopes', () => {
  const original = cipher.encrypt(identity, 'token');
  const envelope = JSON.parse(original);
  const inputs = [
    original.slice(0, -1),
    JSON.stringify({ ...envelope, nonce: envelope.nonce + ' ' }),
    JSON.stringify({ ...envelope, extra: true }),
    JSON.stringify({ ...envelope, tag: '' }),
  ];
  expect(
    inputs.map((value) => {
      try {
        cipher.decrypt(identity, value);
        return false;
      } catch (error) {
        return CredentialEncryptionError.is(error);
      }
    }),
  ).toEqual([true, true, true, true]);
});
