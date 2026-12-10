import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { execa } from 'execa';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnsupportedError } from '../service_start.ts';
import { MissingSystemCertificatesError } from './clickhouse_install_errors.ts';
import { clickHouseCtlTarget, ensureClickHouseInstalled } from './install.ts';
import { lacksSystemCertificates } from './system_certificates.ts';

const home = vi.hoisted(() => ({ dir: '' }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof os }>();
  const fs = await import('node:fs');
  const nodePath = await import('node:path');
  home.dir = fs.mkdtempSync(nodePath.join(actual.default.tmpdir(), 'noemata-clickhouse-home-'));
  return { default: { ...actual.default, homedir: () => home.dir } };
});

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('./system_certificates.ts', () => ({ lacksSystemCertificates: vi.fn() }));
vi.mock('@clack/prompts', () => ({
  log: { warn: vi.fn() },
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
}));

describe('clickHouseCtlTarget', () => {
  it('maps each supported host to the triple clickhousectl publishes', () => {
    const combos: Array<[NodeJS.Platform, string]> = [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['linux', 'arm64'],
      ['linux', 'x64'],
    ];
    expect(
      Object.fromEntries(
        combos.map(([platform, arch]) => [
          `${platform}/${arch}`,
          clickHouseCtlTarget(platform, arch),
        ]),
      ),
    ).toEqual({
      'darwin/arm64': 'aarch64-apple-darwin',
      'darwin/x64': 'x86_64-apple-darwin',
      'linux/arm64': 'aarch64-unknown-linux-musl',
      'linux/x64': 'x86_64-unknown-linux-musl',
    });
  });

  it('refuses a host with no published build', () => {
    expect(() => clickHouseCtlTarget('win32', 'x64')).toThrow(ServiceUnsupportedError);
    expect(() => clickHouseCtlTarget('linux', 'ppc64')).toThrow(ServiceUnsupportedError);
  });
});

describe('ensureClickHouseInstalled', () => {
  const versionsDir = () => path.join(home.dir, '.clickhouse', 'versions');

  /** Creates a `clickhouse` binary under the directory for `version`. */
  async function installBinary(version: string): Promise<string> {
    const binary = path.join(versionsDir(), version, 'clickhouse');
    await fsp.mkdir(path.dirname(binary), { recursive: true });
    await fsp.writeFile(binary, '');
    return binary;
  }

  async function projectLock(locked: string | null): Promise<string> {
    const projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-clickhouse-project-'));
    const lockFile = path.join(projectDir, 'noemata.lock.json');
    if (locked !== null) {
      await fsp.writeFile(lockFile, JSON.stringify({ clickhouse: locked }));
    }
    return lockFile;
  }

  const readLock = async (lockFile: string): Promise<unknown> =>
    JSON.parse(await fsp.readFile(lockFile, 'utf-8'));

  beforeEach(async () => {
    await fsp.rm(path.join(home.dir, '.clickhouse'), { recursive: true, force: true });
    // Provide clickhousectl in the user's bin directory to avoid downloading it.
    const ctl = path.join(home.dir, '.local', 'bin', 'clickhousectl');
    await fsp.mkdir(path.dirname(ctl), { recursive: true });
    await fsp.writeFile(ctl, '', { mode: 0o755 });
    vi.mocked(execa).mockReset();
    vi.mocked(lacksSystemCertificates).mockReset().mockResolvedValue(false);
    vi.mocked(clack.log.warn).mockReset();
  });

  afterAll(async () => {
    await fsp.rm(home.dir, { recursive: true, force: true });
  });

  it('reuses a matching installed binary and records its version in the lock', async () => {
    const binary = await installBinary('26.10.2.103');
    const lockFile = await projectLock(null);

    expect(await ensureClickHouseInstalled('26.10', lockFile)).toBe(binary);
    expect(await readLock(lockFile)).toEqual({ clickhouse: '26.10.2.103' });
    expect(execa).not.toHaveBeenCalled();
  });

  it('reinstalls a satisfying locked version when its binary is missing', async () => {
    await installBinary('26.8.1.1');
    const lockFile = await projectLock('26.10.2.103');
    vi.mocked(execa).mockImplementation((async () => {
      await installBinary('26.10.2.103');
    }) as unknown as typeof execa);

    expect(await ensureClickHouseInstalled('latest', lockFile)).toBe(
      path.join(versionsDir(), '26.10.2.103', 'clickhouse'),
    );
    expect({
      install: vi.mocked(execa).mock.calls.map(([, args]) => args),
      lock: await readLock(lockFile),
      warned: vi.mocked(clack.log.warn).mock.calls.length,
    }).toEqual({
      install: [['local', 'install', '26.10.2.103']],
      lock: { clickhouse: '26.10.2.103' },
      warned: 0,
    });
  });

  it('names missing system CA certificates when the install fails without them', async () => {
    const failure = new Error('Command failed with exit code 1');
    vi.mocked(execa).mockRejectedValue(failure);
    const outcome = async (lacking: boolean) => {
      vi.mocked(lacksSystemCertificates).mockResolvedValue(lacking);
      const error: unknown = await ensureClickHouseInstalled(
        '26.10',
        await projectLock(null),
      ).catch((caught: unknown) => caught);
      return {
        missingCertificates: MissingSystemCertificatesError.is(error),
        cause: MissingSystemCertificatesError.is(error) ? error.cause === failure : null,
        same: error === failure,
      };
    };

    expect({ lacking: await outcome(true), present: await outcome(false) }).toEqual({
      lacking: { missingCertificates: true, cause: true, same: false },
      present: { missingCertificates: false, cause: null, same: true },
    });
  });

  it('warns when the selected version is older than the locked version', async () => {
    const binary = await installBinary('26.8.1.1');
    const lockFile = await projectLock('26.10.2.103');

    expect(await ensureClickHouseInstalled('26.8', lockFile)).toBe(binary);
    expect({
      lock: await readLock(lockFile),
      warning: vi.mocked(clack.log.warn).mock.calls.map(([message]) => message),
    }).toEqual({
      lock: { clickhouse: '26.8.1.1' },
      warning: [expect.stringContaining('Downgrading to 26.8.1.1')],
    });
  });
});
