import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { log, password, select, text } from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { checkClickHouseAccount } from '../../../project/db/check_clickhouse_account.ts';
import { runClickHouseAccountStep } from './clickhouse_account_step.ts';

vi.mock('@clack/prompts', () => ({
  select: vi.fn(),
  text: vi.fn(),
  password: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  isCancel: (value: unknown) => typeof value === 'symbol',
  cancel: vi.fn(),
}));
vi.mock('../../../project/db/check_clickhouse_account.ts', () => ({
  checkClickHouseAccount: vi.fn(),
}));

const BINARY: ProjectDBConfig = { clickhouse: { binary: {} } };
const EXTERNAL: ProjectDBConfig = { clickhouse: { external: { hosts: 'http://ch.test:8123' } } };

let dir: string;
let envFile: string;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', undefined);
  vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', undefined);
  dir = await mkdtemp(join(tmpdir(), 'account-step-'));
  envFile = join(dir, '.env');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** Runs the step and returns the `.env` keys it collected. */
function run(db: ProjectDBConfig, requireUsername = false) {
  return runClickHouseAccountStep(envFile, db, { requireUsername, portOffset: 0 });
}

/** The `.env` keys of a personal project for one account. */
function account(username: string, password: string) {
  return {
    NOEMATA_USERNAME: username,
    NOEMATA_PASSWORD: password,
    NOEMATA_INSTANCE_IDENTITY_USERNAME: username,
    NOEMATA_INSTANCE_IDENTITY_PASSWORD: password,
  };
}

describe('a managed ClickHouse', () => {
  it('uses the default user without a password', async () => {
    vi.mocked(select).mockResolvedValueOnce('default');
    expect(await run(BINARY)).toEqual(account('default', ''));
    expect(text).not.toHaveBeenCalled();
  });

  it('sets a password on the `default` user, keeping the one in `.env` when asked', async () => {
    await writeFile(envFile, 'NOEMATA_USERNAME=default\nNOEMATA_PASSWORD=existing\n');
    vi.mocked(select).mockResolvedValueOnce('password').mockResolvedValueOnce('keep');
    expect(await run(BINARY)).toEqual(account('default', 'existing'));
    // The account in `.env` has a password, so that choice is preselected.
    expect(select).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ initialValue: 'password' }),
    );
  });
});

describe('an external ClickHouse', () => {
  it('offers the default user', async () => {
    vi.mocked(select).mockResolvedValueOnce('default');
    expect(await run(EXTERNAL)).toEqual(account('default', ''));
  });

  it('asks for a username when one is required, and asks again while ClickHouse rejects the credentials', async () => {
    await writeFile(envFile, 'NOEMATA_USERNAME=jane\n');
    vi.mocked(text).mockResolvedValueOnce('jane').mockResolvedValueOnce('jane');
    vi.mocked(password).mockResolvedValueOnce('nope').mockResolvedValueOnce('secret');
    vi.mocked(checkClickHouseAccount)
      .mockResolvedValueOnce({ rejected: { message: 'Authentication failed' } })
      .mockResolvedValueOnce({ accepted: {} });

    expect(await run(EXTERNAL, true)).toEqual(account('jane', 'secret'));
    // The account kind is not offered, and the username in `.env` is the suggestion.
    expect(select).not.toHaveBeenCalled();
    expect(text).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'jane' }));
    expect(vi.mocked(checkClickHouseAccount).mock.calls.map(([, , auth]) => auth)).toEqual([
      { username: 'jane', password: 'nope' },
      { username: 'jane', password: 'secret' },
    ]);
    expect(log.error).toHaveBeenCalledWith(
      'ClickHouse at http://ch.test:8123 rejected these credentials: Authentication failed',
    );
  });

  it('keeps credentials it could not check, with a warning', async () => {
    vi.mocked(select).mockResolvedValueOnce('password');
    vi.mocked(text).mockResolvedValueOnce('jane');
    vi.mocked(password).mockResolvedValueOnce('');
    vi.mocked(checkClickHouseAccount).mockResolvedValueOnce({
      unreachable: { reason: 'connect ECONNREFUSED' },
    });

    expect(await run(EXTERNAL)).toEqual(account('jane', ''));
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not check these credentials (connect ECONNREFUSED)'),
    );
  });
});

it.each([
  'NOEMATA_INSTANCE_IDENTITY_USERNAME=service\n',
  'NOEMATA_INSTANCE_IDENTITY_PASSWORD=service-secret\n',
  'NOEMATA_INSTANCE_IDENTITY_USERNAME=service\nNOEMATA_INSTANCE_IDENTITY_PASSWORD=service-secret\n',
])(
  'keeps separately configured instance-identity fields when choosing a user: %s',
  async (content) => {
    await writeFile(envFile, content);
    vi.mocked(select).mockResolvedValueOnce('default');
    expect(await run(EXTERNAL)).toEqual({ NOEMATA_USERNAME: 'default', NOEMATA_PASSWORD: '' });
  },
);

it('cancels external validation when the user interrupts and removes its listener', async () => {
  const listeners = process.listenerCount('SIGINT');
  vi.mocked(text).mockResolvedValueOnce('jane');
  vi.mocked(password).mockResolvedValueOnce('secret');
  vi.mocked(checkClickHouseAccount).mockImplementationOnce(
    async (_db, _portOffset, _auth, signal) => {
      expect(signal.aborted).toBe(false);
      process.emit('SIGINT');
      signal.throwIfAborted();
      return { accepted: {} };
    },
  );
  await expect(run(EXTERNAL, true)).rejects.toMatchObject({ name: 'AbortError' });
  expect(process.listenerCount('SIGINT')).toBe(listeners);
  expect(log.warn).not.toHaveBeenCalled();
});
