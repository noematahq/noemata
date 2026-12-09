import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execa } from 'execa';
import { ChecksumMismatchError } from './binary_install_errors.ts';

/** Whether `filePath` exists and is readable. */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Point `linkPath` at `target`, replacing whatever was there. */
export async function ensureSymlink(target: string, linkPath: string): Promise<void> {
  await fsp.rm(linkPath, { force: true });
  await fsp.symlink(target, linkPath);
}

/**
 * The latest release tag of a GitHub repository (`owner/name`), verbatim — the
 * `v` prefix is the upstream's business, since some download URLs carry it and
 * some don't.
 */
export async function resolveLatestGitHubTag(repo: string): Promise<string> {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} ${res.statusText} while resolving latest ${repo}`);
  }
  const body = (await res.json()) as { tag_name?: string };
  if (!body.tag_name) {
    throw new Error(`GitHub API response for ${repo} is missing tag_name`);
  }
  return body.tag_name;
}

export interface DownloadTarballBinaryOptions {
  /** URL of the `.tar.gz` to fetch. */
  url: string;
  /** Path of the wanted binary *inside* the archive. */
  member: string;
  /** Where to write the extracted binary (made executable). */
  destBinary: string;
  /** The SHA-256 digest (lowercase hex) the downloaded archive must have. */
  sha256: string;
}

/**
 * Fetch a `.tar.gz` over HTTPS and extract a single member from it to
 * {@link DownloadTarballBinaryOptions.destBinary}, chmod 0755.
 *
 * The archive must have the digest {@link DownloadTarballBinaryOptions.sha256},
 * or the download fails with `ChecksumMismatchError` and nothing is extracted.
 *
 * The download is deliberately ours rather than a vendor's `curl … | sh`
 * one-liner: nothing we fetch is executed as a shell script, only the named
 * binary is taken out of the archive, and it lands where we choose instead of
 * wherever an installer decided to put it.
 */
export async function downloadTarballBinary({
  url,
  member,
  destBinary,
  sha256,
}: DownloadTarballBinaryOptions): Promise<void> {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-install-'));
  const tarball = path.join(tmpDir, 'download.tar.gz');

  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tarball));

    const actual = await sha256OfFile(tarball);
    if (actual !== sha256) {
      throw new ChecksumMismatchError(url, sha256, actual);
    }

    await execa('tar', ['-xzf', tarball, '-C', tmpDir, member], { stdio: 'inherit' });

    await fsp.copyFile(path.join(tmpDir, member), destBinary);
    await fsp.chmod(destBinary, 0o755);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface DownloadBinaryOptions {
  /** URL of the executable to fetch. */
  url: string;
  /** Where to write the executable (made executable). */
  destBinary: string;
  /** The SHA-256 digest (lowercase hex) the download must have. */
  sha256: string;
}

/**
 * Downloads an executable over HTTPS, verifies its SHA-256 digest, writes it
 * to {@link DownloadBinaryOptions.destBinary}, and sets mode 0755. Throws
 * `ChecksumMismatchError` when the digest does not match. Use
 * {@link downloadTarballBinary} for archived releases.
 */
export async function downloadBinary({
  url,
  destBinary,
  sha256,
}: DownloadBinaryOptions): Promise<void> {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-install-'));
  const download = path.join(tmpDir, 'download');

  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(download));

    const actual = await sha256OfFile(download);
    if (actual !== sha256) {
      throw new ChecksumMismatchError(url, sha256, actual);
    }

    await fsp.copyFile(download, destBinary);
    await fsp.chmod(destBinary, 0o755);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The SHA-256 digest of the file at `filePath`, as lowercase hex. */
async function sha256OfFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

/**
 * The SHA-256 digest that a checksum file lists for `fileName`. Each line is
 * either `<hex digest>  <file name>` (the `sha256sum` format) or a bare
 * `<hex digest>`, which a per-file checksum such as `<file name>.sha256` holds.
 */
export function parseChecksumFile(contents: string, fileName: string): string {
  for (const line of contents.split('\n')) {
    const match = /^([0-9a-f]{64})(?:\s+\*?(.+))?$/i.exec(line.trim());
    if (match && (match[2] === undefined || match[2] === fileName)) {
      return match[1]!.toLowerCase();
    }
  }
  throw new Error(`The checksum file lists no SHA-256 digest for ${fileName}`);
}

/** The body of `url`, or `null` when the server answers 404. */
export async function fetchTextIfFound(url: string): Promise<string | null> {
  const res = await fetch(url);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`GET ${url} → ${res.status} ${res.statusText}`);
  }
  return res.text();
}
