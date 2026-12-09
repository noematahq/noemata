import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Logger } from '@noemata/telemetry/logger';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { SecretEnvironmentShadowedError } from '@noemata/secrets/server/secret_environment.ts';
import { openSecretEnvironment } from './secret_environment.ts';

let dir: string;
let lifetime: AbortController;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'noemata-secret-environment-'));
  lifetime = new AbortController();
});
afterEach(async () => {
  lifetime.abort();
  await rm(dir, { recursive: true, force: true });
});

/** A logger that records warnings. */
function recordingLogger(warnings: string[]): Logger {
  return { ...SILENT_LOGGER, warn: (message: unknown) => warnings.push(String(message)) };
}

it('is null on a host that does not allow environment secrets', async () => {
  expect(
    await openSecretEnvironment({
      secrets: {},
      process: { NOEMATA_SECRET_TOKEN: 'token' },
      envFile: join(dir, '.env'),
      logger: SILENT_LOGGER,
    }),
  ).toBeNull();
});

it('prefers process values, warns about conflicts, and reads the env file again after it changes', async () => {
  const envFile = join(dir, '.env');
  await writeFile(
    envFile,
    'NOEMATA_SECRET_SHARED=file\nNOEMATA_SECRET_FILE=first\nNOEMATA_OTHER=ignored\n',
  );
  const warnings: string[] = [];
  const environment = await openSecretEnvironment({
    secrets: { env: {} },
    process: { NOEMATA_SECRET_SHARED: 'process', PATH: '/bin' },
    envFile,
    logger: recordingLogger(warnings),
  });
  const before = Object.fromEntries(await environment!.current(lifetime.signal));
  await writeFile(envFile, 'NOEMATA_SECRET_SHARED=file\nNOEMATA_SECRET_FILE=second-value\n');
  const after = Object.fromEntries(await environment!.current(lifetime.signal));
  expect({ before, after, warnings }).toEqual({
    before: { NOEMATA_SECRET_SHARED: 'process', NOEMATA_SECRET_FILE: 'first' },
    after: { NOEMATA_SECRET_SHARED: 'process', NOEMATA_SECRET_FILE: 'second-value' },
    warnings: [
      `NOEMATA_SECRET_SHARED is set in the process environment and in ${envFile}; the process value is used.`,
    ],
  });
});

it('reads process values alone when the env file is absent', async () => {
  const environment = await openSecretEnvironment({
    secrets: { env: {} },
    process: { NOEMATA_SECRET_TOKEN: 'token' },
    envFile: join(dir, '.env'),
    logger: SILENT_LOGGER,
  });
  expect(Object.fromEntries(await environment!.current(lifetime.signal))).toEqual({
    NOEMATA_SECRET_TOKEN: 'token',
  });
});

it('writes the env file so that the next read sees the value, unless the process sets the variable', async () => {
  const envFile = join(dir, '.env');
  await writeFile(envFile, 'NOEMATA_OTHER=kept\n');
  const environment = await openSecretEnvironment({
    secrets: { env: {} },
    process: { NOEMATA_SECRET_PROCESS: 'process' },
    envFile,
    logger: SILENT_LOGGER,
  });
  await environment!.file!.write('NOEMATA_SECRET_TOKEN', 'token', lifetime.signal);
  const written = Object.fromEntries(await environment!.current(lifetime.signal));
  await environment!.file!.write('NOEMATA_SECRET_TOKEN', undefined, lifetime.signal);
  expect({
    written,
    removed: Object.fromEntries(await environment!.current(lifetime.signal)),
    file: await readFile(envFile, 'utf8'),
  }).toEqual({
    written: { NOEMATA_SECRET_PROCESS: 'process', NOEMATA_SECRET_TOKEN: 'token' },
    removed: { NOEMATA_SECRET_PROCESS: 'process' },
    file: 'NOEMATA_OTHER=kept\n',
  });
  await expect(
    environment!.file!.write('NOEMATA_SECRET_PROCESS', 'file', lifetime.signal),
  ).rejects.toSatisfy(SecretEnvironmentShadowedError.is);
  await expect(environment!.file!.write('PATH', 'file', lifetime.signal)).rejects.toMatchObject({
    reason: 'forbidden_env',
  });
});
