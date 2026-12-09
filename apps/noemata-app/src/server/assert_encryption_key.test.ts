import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_ENCRYPTION_KEY } from '@noemata/app-config/defaults.ts';
import { assertUsableEncryptionKey } from './assert_encryption_key.ts';
import { PlaceholderEncryptionKeyError } from './encryption_key_errors.ts';

const REAL_KEY = 'a'.repeat(64);

describe('assertUsableEncryptionKey', () => {
  it('refuses to boot production on the placeholder key, naming the fix', () => {
    const boot = () => assertUsableEncryptionKey({ key: PLACEHOLDER_ENCRYPTION_KEY, dev: false });
    expect(boot).toThrow(PlaceholderEncryptionKeyError);
    expect(boot).toThrow(/NOEMATA_ENCRYPTION_SERVER_KEY[\s\S]*openssl rand -hex 32/);
  });

  it('allows development on the placeholder key', () => {
    expect(() =>
      assertUsableEncryptionKey({ key: PLACEHOLDER_ENCRYPTION_KEY, dev: true }),
    ).not.toThrow();
  });

  it('allows production on a configured key', () => {
    expect(() => assertUsableEncryptionKey({ key: REAL_KEY, dev: false })).not.toThrow();
  });
});
