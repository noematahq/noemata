import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeploymentContentMismatchError,
  InvalidRevisionTreeNameError,
} from '../../shared/deployment/deployment_errors.ts';
import type { RevisionTreeStore } from '../../shared/deployment/revision_tree_store.ts';
import type { FileScope } from '../../shared/file_layer/file_layer.ts';
import type { Tree } from '../../shared/file_layer/tree.ts';
import type { File, FileEntry } from '../../shared/file_system/file.ts';
import { contentKindForPath } from '../../shared/file_system/file_contents.ts';
import { FileNotFoundError } from '../../shared/file_system/file_errors.ts';
import { hashFileContents } from '../../shared/file_system/file_hash.ts';
import { createPathMatcher } from '../../shared/file_system/path_pattern.ts';
import type { RevisionReadResult } from '../../shared/working_directory/revision_working_directory.ts';

/**
 * Stores revision trees and file contents on disk when a deployment has no file store.
 *
 * - `trees/<revision id>.json` lists the entries of one revision.
 * - `blobs/<hash>` stores each content hash once. Revisions can share files.
 *
 * Renames completed temporary files into place so readers never see partial
 * contents.
 */
export class DiskRevisionTrees implements RevisionTreeStore {
  private readonly directory: string;

  constructor(options: { directory: string }) {
    this.directory = path.resolve(options.directory);
  }

  async write(
    id: string,
    tree: readonly FileEntry[],
    changed: readonly File[],
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    await Promise.all(
      changed.map((file) =>
        this.replace(
          this.blobPath(file.hash),
          'string' in file.contents ? file.contents.string : file.contents.binary,
        ),
      ),
    );
    // A tree must not name contents that no revision stored.
    await Promise.all(
      tree.map(async (entry) => {
        if (!(await exists(this.blobPath(entry.hash)))) {
          throw new DeploymentContentMismatchError(entry.path);
        }
      }),
    );
    signal.throwIfAborted();
    const entries = [...tree].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    await this.replace(this.treePath(id), JSON.stringify({ entries }));
  }

  async list(id: string, scope: FileScope, signal: AbortSignal): Promise<Tree> {
    signal.throwIfAborted();
    const raw = await fs.readFile(this.treePath(id), 'utf8').catch((error: unknown) => {
      if (isErrnoCode(error, 'ENOENT')) {
        throw new FileNotFoundError(`Tree of revision ${id}`);
      }
      throw error;
    });
    const { entries }: { entries: FileEntry[] } = JSON.parse(raw);
    const matches = createPathMatcher(scope);
    return {
      entries: new Map(
        entries.filter((entry) => matches(entry.path)).map((entry) => [entry.path, entry]),
      ),
    };
  }

  async read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return Promise.all(
      entries.map(async (entry): Promise<RevisionReadResult> => {
        try {
          const buffer = await fs.readFile(this.blobPath(entry.hash));
          const contents =
            contentKindForPath(entry.path) === 'binary'
              ? { binary: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) }
              : { string: buffer.toString('utf8') };
          if (hashFileContents(contents) !== entry.hash) {
            return { error: new DeploymentContentMismatchError(entry.path) };
          }
          return { file: { ...entry, contents } };
        } catch (error) {
          if (isErrnoCode(error, 'ENOENT')) {
            return { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) };
          }
          return { error: error instanceof Error ? error : new Error(String(error)) };
        }
      }),
    );
  }

  private treePath(id: string): string {
    return path.join(this.directory, 'trees', `${assertName(id)}.json`);
  }

  private blobPath(hash: string): string {
    return path.join(this.directory, 'blobs', assertName(hash));
  }

  private async replace(file: string, data: string | Uint8Array): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, data, { flag: 'wx' });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
}

/** Rejects revision ids and hashes that contain a path separator. */
function assertName(name: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new InvalidRevisionTreeNameError(name);
  }
  return name;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
