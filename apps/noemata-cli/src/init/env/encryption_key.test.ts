import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { ensureEncryptionKey } from './encryption_key.ts';

describe('ensureEncryptionKey', () => {
  let root: string;
  let envFile: string;

  beforeEach(async () => {
    for (const key of ['NOEMATA_ENCRYPTION_SERVER_KEY', 'NOEMATA_ENCRYPTION_CREDENTIAL_KEY']) {
      vi.stubEnv(key, undefined);
    }
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-dek-'));
    envFile = path.join(root, '.env');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('generates a 256-bit key when `.env` does not exist', async () => {
    await ensureEncryptionKey(envFile);

    const env = await readEnvFile(envFile);
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).toMatch(/^[0-9a-f]{64}$/);
  });

  it('renames the legacy key without rotating it and leaves credential configuration alone', async () => {
    const key = 'ab'.repeat(32);
    await fsp.writeFile(
      envFile,
      `NOEMATA_ENCRYPTION_KEY=${key}\nNOEMATA_ENCRYPTION_CREDENTIAL_KEY=${'cd'.repeat(32)}\n`,
    );
    await ensureEncryptionKey(envFile);
    expect(await readEnvFile(envFile)).toEqual({
      NOEMATA_ENCRYPTION_SERVER_KEY: key,
      NOEMATA_ENCRYPTION_CREDENTIAL_KEY: 'cd'.repeat(32),
    });
  });

  it('preserves an explicit server key over a legacy entry', async () => {
    await fsp.writeFile(
      envFile,
      `NOEMATA_ENCRYPTION_SERVER_KEY=${'ab'.repeat(32)}\nNOEMATA_ENCRYPTION_KEY=${'cd'.repeat(32)}\n`,
    );
    await ensureEncryptionKey(envFile);
    expect(await readEnvFile(envFile)).toEqual({ NOEMATA_ENCRYPTION_SERVER_KEY: 'ab'.repeat(32) });
  });

  it('generates a different key per project', async () => {
    const other = path.join(root, 'other.env');
    await Promise.all([ensureEncryptionKey(envFile), ensureEncryptionKey(other)]);

    const [first, second] = await Promise.all([readEnvFile(envFile), readEnvFile(other)]);
    expect(first.NOEMATA_ENCRYPTION_SERVER_KEY).not.toEqual(second.NOEMATA_ENCRYPTION_SERVER_KEY);
  });

  it('leaves an existing key untouched', async () => {
    const rotated = 'ab'.repeat(32);
    await fsp.writeFile(envFile, `NOEMATA_ENCRYPTION_SERVER_KEY=${rotated}\n`, 'utf-8');

    await ensureEncryptionKey(envFile);
    await ensureEncryptionKey(envFile);

    const env = await readEnvFile(envFile);
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).toBe(rotated);
  });

  it.each(['', 'invalid', '00'.repeat(32)])(
    'rejects invalid keys without rewriting them: %j',
    async (value) => {
      const content = `NOEMATA_ENCRYPTION_SERVER_KEY=${value}\n`;
      await fsp.writeFile(envFile, content);
      await expect(ensureEncryptionKey(envFile)).rejects.toThrow('must be a nonzero');
      expect(await fsp.readFile(envFile, 'utf8')).toBe(content);
    },
  );

  it('honors a supplied server key without saving it or generating a fallback', async () => {
    vi.stubEnv('NOEMATA_ENCRYPTION_SERVER_KEY', 'ab'.repeat(32));
    await ensureEncryptionKey(envFile);
    expect(await readEnvFile(envFile)).toEqual({});
  });

  it('rejects an invalid supplied key even when the stored key is valid', async () => {
    const content = `NOEMATA_ENCRYPTION_SERVER_KEY=${'ab'.repeat(32)}\n`;
    await fsp.writeFile(envFile, content);
    vi.stubEnv('NOEMATA_ENCRYPTION_SERVER_KEY', '');
    await expect(ensureEncryptionKey(envFile)).rejects.toThrow('NOEMATA_ENCRYPTION_SERVER_KEY');
    expect(await fsp.readFile(envFile, 'utf8')).toBe(content);
  });

  it('rejects an invalid shared credential key before generating a server key', async () => {
    vi.stubEnv('NOEMATA_ENCRYPTION_CREDENTIAL_KEY', 'invalid');
    await expect(ensureEncryptionKey(envFile)).rejects.toThrow('NOEMATA_ENCRYPTION_CREDENTIAL_KEY');
    expect(await readEnvFile(envFile)).toEqual({});
  });

  it("preserves the user's other `.env` entries", async () => {
    await fsp.writeFile(envFile, 'NOEMATA_PASSWORD=hunter2\nMY_OWN=value\n', 'utf-8');

    await ensureEncryptionKey(envFile);

    const env = await readEnvFile(envFile);
    expect(env.NOEMATA_PASSWORD).toBe('hunter2');
    expect(env.MY_OWN).toBe('value');
  });
});
