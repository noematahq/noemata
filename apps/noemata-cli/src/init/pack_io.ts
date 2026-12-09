import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Shared file-IO helpers for the two pack installers (`installFramePacks` and
 * `installSkills`): sha256-keyed write-if-changed, stale-file removal, and posix
 * path handling. The installers differ in what counts as a pack file (extension
 * allow-list vs whole-folder), so that lives in each.
 *
 * `installFramePacks` also records what it wrote in a `.pack.json` manifest via
 * the JSON-manifest helpers below; `installSkills` reconstructs its install set
 * from the `noemata-`-prefixed skill dirs it owns instead, so it doesn't use them.
 */

export interface PackFile {
  /** Path relative to the destination directory, using posix separators. */
  relPath: string;
  contents: Buffer;
}

export interface InstalledFile {
  relPath: string;
  sha256: string;
  /** `true` when this run wrote the file to disk (vs skipping an idempotent rewrite). */
  written: boolean;
}

export function sha256(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex');
}

export async function tryHashFile(absPath: string): Promise<string | null> {
  try {
    const contents = await fsp.readFile(absPath);
    return sha256(contents);
  } catch {
    return null;
  }
}

/**
 * Write `file` into `installDir` only when its sha256 differs from what's
 * currently on disk. Skipping byte-identical rewrites avoids mtime churn and
 * spurious watcher reloads on idempotent `noemata compose up` restarts. Returns the
 * resulting hash and whether a write actually happened.
 */
export async function writePackFile(installDir: string, file: PackFile): Promise<InstalledFile> {
  const absPath = path.join(installDir, file.relPath);
  const sourceHash = sha256(file.contents);

  const existing = await tryHashFile(absPath);
  if (existing === sourceHash) {
    return { relPath: file.relPath, sha256: sourceHash, written: false };
  }

  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  await fsp.writeFile(absPath, file.contents);
  return { relPath: file.relPath, sha256: sourceHash, written: true };
}

/**
 * Read and parse a JSON manifest from `<installDir>/<filename>`.
 * Returns `null` when the file is missing or unparseable — callers
 * treat a missing manifest the same as an empty one.
 */
export async function readJSONManifest<T>(installDir: string, filename: string): Promise<T | null> {
  const file = path.join(installDir, filename);
  try {
    const text = await fsp.readFile(file, 'utf-8');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function writeJSONManifest(
  installDir: string,
  filename: string,
  manifest: unknown,
): Promise<void> {
  await fsp.mkdir(installDir, { recursive: true });
  const file = path.join(installDir, filename);
  await fsp.writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
}

/**
 * Remove a file at a manifest-supplied relative path, refusing paths
 * that escape `baseDir`. Manifests are Noemata-written, but a tampered
 * file should not be able to direct `fsp.rm` outside its install dir.
 * Empty parent dirs up to (and including) `baseDir` are cleaned up.
 */
export async function removeWithinDir(baseDir: string, relPath: string): Promise<void> {
  const target = path.resolve(baseDir, relPath);
  const rel = path.relative(baseDir, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return;
  }
  await fsp.rm(target, { force: true });
  await removeEmptyDirsUpTo(path.dirname(target), baseDir);
}

/**
 * Walk upward from `dir` removing empty directories until `stopAt` is
 * reached (inclusive). Silently bails on any non-empty dir.
 */
export async function removeEmptyDirsUpTo(dir: string, stopAt: string): Promise<void> {
  let current = dir;
  while (true) {
    try {
      await fsp.rmdir(current);
    } catch {
      return;
    }
    if (current === stopAt) {
      return;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return;
    }
    current = parent;
  }
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
