import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { execa } from 'execa';
import { downloadTarballBinary, fileExists } from '../binary_install.ts';
import { NOEMATA_BIN_DIR } from '../process/bin_dir.ts';
import { findBinary } from '../process/find_binary.ts';
import { ServiceUnsupportedError } from '../service_start.ts';
import { readVersionsLock, satisfies, updateVersionsLock } from '../version_lock.ts';
import { MissingSystemCertificatesError } from './clickhouse_install_errors.ts';
import { lacksSystemCertificates } from './system_certificates.ts';
import { isDowngrade } from './version_compare.ts';

/** Where `curl https://clickhouse.com/cli | sh` drops the binary, if a user ran it. */
const CLICKHOUSECTL_USER_BIN = path.join(os.homedir(), '.local', 'bin', 'clickhousectl');
const CLICKHOUSECTL_BIN = path.join(NOEMATA_BIN_DIR, 'clickhousectl');
/**
 * The clickhousectl release to install. clickhousectl publishes no checksums,
 * so each target's archive digest is recorded here. Update the version and
 * all four digests together.
 */
const CLICKHOUSECTL_TAG = 'v0.4.2';
const CLICKHOUSECTL_SHA256: Record<ClickHouseCtlTarget, string> = {
  'aarch64-apple-darwin': '7d157ea20c3c13c9bacc47fd447b85e44482a27dc44512beaa4eee7acf956e90',
  'x86_64-apple-darwin': 'f997638a37b63400fb50664a4455b5105a5112cd20cf1ce7abc064aa9bbf99e6',
  'aarch64-unknown-linux-musl': 'b8b8771c5e6a9a3d9f4649200c7c74a7c30daf7027e0628cfc14a6f2bf083e06',
  'x86_64-unknown-linux-musl': '1d42e3834cd5781ee04efd3a926daed89b19318bf550044e7930ebd8c5c48658',
};
const CLICKHOUSECTL_BUILDS_URL = 'https://builds.clickhouse.com/clickhousectl';
const CLICKHOUSE_VERSIONS_DIR = path.join(os.homedir(), '.clickhouse', 'versions');

/**
 * Resolve `clickhousectl`, installing it if absent. Choosing the managed
 * (binary) ClickHouse mode already opts into a local install, so we provision
 * it unattended rather than re-asking at every `up`.
 */
async function ensureClickHouseCtl(): Promise<string> {
  // `~/.noemata/bin` (ours) and `$PATH` are both covered by `findBinary`; the
  // vendor script's `~/.local/bin` is checked explicitly because it is often
  // not on `$PATH`, and re-installing over a perfectly good binary at every
  // ClickHouse cache miss would be rude.
  const found = (await findBinary('clickhousectl')) ?? (await findBinary(CLICKHOUSECTL_USER_BIN));
  if (found) {
    return found;
  }

  const target = clickHouseCtlTarget(process.platform, process.arch);
  const spinner = clack.spinner();
  spinner.start('Installing clickhousectl (ClickHouse’s official CLI)…');
  try {
    // Deliberately not `curl https://clickhouse.com/cli | sh`: that script
    // unpacks this same tarball without checking it, and piping remote shell
    // code into an interpreter is barred outright by many corporate policies.
    // We download a pinned release ourselves and check its digest.
    const tag = CLICKHOUSECTL_TAG;
    const name = `clickhousectl-${target}-${tag}`;
    await fsp.mkdir(NOEMATA_BIN_DIR, { recursive: true });
    await downloadTarballBinary({
      url: `${CLICKHOUSECTL_BUILDS_URL}/${name}.tar.gz`,
      member: `${name}/clickhousectl`,
      destBinary: CLICKHOUSECTL_BIN,
      sha256: CLICKHOUSECTL_SHA256[target],
    });
    spinner.stop(`clickhousectl ${tag} installed to ${CLICKHOUSECTL_BIN}.`);
  } catch (err) {
    spinner.stop('clickhousectl install failed.');
    throw err;
  }

  return CLICKHOUSECTL_BIN;
}

/** A target triple that clickhousectl publishes builds for. */
export type ClickHouseCtlTarget =
  `${'aarch64' | 'x86_64'}-${'apple-darwin' | 'unknown-linux-musl'}`;

/**
 * The Rust target triple clickhousectl publishes its builds under, e.g.
 * `aarch64-apple-darwin`. Takes the host's platform/arch as arguments so the
 * mapping — which no local run can exercise for the other three targets — is
 * testable.
 */
export function clickHouseCtlTarget(platform: NodeJS.Platform, arch: string): ClickHouseCtlTarget {
  let platformTarget: 'apple-darwin' | 'unknown-linux-musl';
  switch (platform) {
    case 'darwin':
      platformTarget = 'apple-darwin';
      break;
    case 'linux':
      platformTarget = 'unknown-linux-musl';
      break;
    default:
      throw new ServiceUnsupportedError(
        `Auto-install of clickhousectl is not supported on ${platform}.`,
      );
  }

  let archTarget: 'aarch64' | 'x86_64';
  switch (arch) {
    case 'arm64':
      archTarget = 'aarch64';
      break;
    case 'x64':
      archTarget = 'x86_64';
      break;
    default:
      throw new ServiceUnsupportedError(
        `Auto-install of clickhousectl is not supported on ${arch}.`,
      );
  }

  return `${archTarget}-${platformTarget}`;
}

export async function ensureClickHouseInstalled(
  version: string,
  lockFile: string,
): Promise<string> {
  const locked = (await readVersionsLock(lockFile)).clickhouse;
  if (locked !== undefined && satisfies(version, locked)) {
    // Reinstall the locked version because the project's data directory was
    // written by that version.
    const cached = binaryPath(locked);
    return (await fileExists(cached)) ? cached : (await installClickHouse(locked)).binary;
  }

  const installed = (await locateNewestSatisfying(version)) ?? (await installClickHouse(version));
  if (isDowngrade(installed.version, locked)) {
    clack.log.warn(
      `ClickHouse was last installed at ${locked}. ` +
        `Downgrading to ${installed.version} can fail to open the existing data directory ` +
        `(ClickHouse storage formats are not backward-compatible). ` +
        `Wipe \`.data/clickhouse/data/\` to start fresh if the server refuses to launch.`,
    );
  }
  await updateVersionsLock(lockFile, { clickhouse: installed.version });
  return installed.binary;
}

/** Installs ClickHouse with clickhousectl and returns its version and binary path. */
async function installClickHouse(version: string): Promise<{ version: string; binary: string }> {
  const ctl = await ensureClickHouseCtl();
  const target = version === 'latest' ? 'stable' : version;

  const spinner = clack.spinner();
  spinner.start(`Installing ClickHouse ${version}…`);
  try {
    await execa(ctl, ['local', 'install', target], { stdio: 'inherit' });
    spinner.stop(`ClickHouse ${version} installed.`);
  } catch (err) {
    spinner.stop(`ClickHouse install failed.`);
    if (await lacksSystemCertificates()) {
      throw new MissingSystemCertificatesError({ cause: err });
    }
    throw err;
  }

  const installed = await locateNewestSatisfying(version);
  if (!installed) {
    throw new Error(
      `clickhousectl install completed but no \`clickhouse\` binary was found under ${CLICKHOUSE_VERSIONS_DIR}.`,
    );
  }
  return installed;
}

function binaryPath(version: string): string {
  return path.join(CLICKHOUSE_VERSIONS_DIR, version, 'clickhouse');
}

/**
 * Finds the installed version under `~/.clickhouse/versions` that satisfies
 * `version` (exact or dot-prefix match; any version for `latest`) and whose
 * `clickhouse` binary was modified most recently. Returns `null` when no
 * installed binary satisfies `version`.
 */
async function locateNewestSatisfying(
  version: string,
): Promise<{ version: string; binary: string } | null> {
  let entries: string[];
  try {
    entries = await fsp.readdir(CLICKHOUSE_VERSIONS_DIR);
  } catch {
    return null;
  }

  const candidates =
    version === 'latest'
      ? entries
      : entries.filter((e) => e === version || e.startsWith(`${version}.`));

  if (candidates.length === 0) {
    return null;
  }

  const withMtime = await Promise.all(
    candidates.map(async (entry) => {
      const binary = binaryPath(entry);
      try {
        const stat = await fsp.stat(binary);
        return { version: entry, binary, mtime: stat.mtimeMs };
      } catch {
        return null;
      }
    }),
  );
  const sorted = withMtime
    .filter((x): x is { version: string; binary: string; mtime: number } => x !== null)
    .sort((a, b) => b.mtime - a.mtime);
  const top = sorted[0];
  return top ? { version: top.version, binary: top.binary } : null;
}
