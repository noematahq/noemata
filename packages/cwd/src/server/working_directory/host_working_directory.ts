import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { throwBulkErrors } from '../../shared/file_system/bulk_errors.ts';
import {
  FileNotFoundError,
  PathOutsideWorkingDirectoryError,
  StaleContentError,
  SymbolicLinkPathError,
  UnservedPathError,
} from '../../shared/file_system/file_errors.ts';
import type { FileContents } from '../../shared/file_system/file_contents.ts';
import { assertContentsKind, contentKindForPath } from '../../shared/file_system/file_contents.ts';
import { hashFileContents, withHash } from '../../shared/file_system/file_hash.ts';
import {
  createPathMatcher,
  patternEnumerationRoot,
} from '../../shared/file_system/path_pattern.ts';
import type {
  Condition,
  FileBulkOperationResult,
  FileBulkOperationResultSuccess,
  FileDeleteOptions,
  FileDeleteResult,
  FileEntryOptions,
  FileEntryResult,
  FileExistsOptions,
  FileExistsResult,
  FileFindOptions,
  FileFindResult,
  FileFindResultItem,
  FileOperation,
  FileReadOptions,
  FileReadResult,
  FileSearchOptions,
  FileSearchResult,
  FileSearchResultItem,
  FileWriteOptions,
  FileWriteResult,
} from '../../shared/file_system/file_operation.ts';
import type { WorkingDirectory } from '../../shared/working_directory/working_directory.ts';
import { passesThroughSymbolicLink } from './symbolic_links.ts';

interface HostWorkingDirectoryOptions {
  cwd: string;
  /** Permissions for files written by this directory; omitted preserves existing modes or uses 0666 for new files. */
  fileMode?: number;
  /**
   * Paths, relative to `cwd`, for which reading, listing, or writing throws
   * `UnservedPathError`. The disk layer hides machine-local state. The area
   * layers apply their own scopes and pass no `hidden`.
   */
  hidden?: (path: string) => boolean;
}

const DEFAULT_FIND_PATTERN = '**/*';

// Local workspaces have one process owner; directory objects share path serialization.
const mutations = new Map<string, Promise<unknown>>();

async function serializeMutation<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = mutations.get(file) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(operation);
  mutations.set(file, pending);
  try {
    return await pending;
  } finally {
    if (mutations.get(file) === pending) {
      mutations.delete(file);
    }
  }
}

export class HostWorkingDirectory implements WorkingDirectory {
  private readonly cwd: string;
  private readonly fileMode: number | null;
  private readonly hidden: ((path: string) => boolean) | null;

  constructor({ cwd, hidden, fileMode }: HostWorkingDirectoryOptions) {
    this.cwd = path.resolve(cwd);
    this.fileMode = fileMode ?? null;
    this.hidden = hidden ?? null;
  }

  async read(options: FileReadOptions, signal: AbortSignal): Promise<FileReadResult> {
    return this.readResolved(await this.resolvePath(options.path), options.path, signal);
  }

  async write(options: FileWriteOptions, signal: AbortSignal): Promise<FileWriteResult> {
    const fullPath = await this.resolvePath(options.path);
    assertContentsKind(options.path, options.contents);
    return serializeMutation(fullPath, async () => {
      signal.throwIfAborted();
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await this.checkCondition(fullPath, options.path, options.condition, signal);
      const data = 'string' in options.contents ? options.contents.string : options.contents.binary;
      const metadata = await fs.stat(fullPath).catch((error: unknown) => {
        if (isErrnoCode(error, 'ENOENT')) {
          return null;
        }
        throw error;
      });
      const temporary = `${fullPath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, data, {
          flag: 'wx',
          mode: this.fileMode ?? metadata?.mode ?? 0o666,
        });
        if ('ifAbsent' in options.condition) {
          try {
            await fs.link(temporary, fullPath);
          } catch (error) {
            if (isErrnoCode(error, 'EEXIST')) {
              throw new StaleContentError(
                options.path,
                null,
                await this.readHash(fullPath, signal),
              );
            }
            throw error;
          }
        } else {
          await fs.rename(temporary, fullPath);
        }
      } finally {
        await fs.unlink(temporary).catch((error: unknown) => {
          if (!isErrnoCode(error, 'ENOENT')) {
            throw error;
          }
        });
      }
      return { path: options.path, hash: hashFileContents(options.contents) };
    });
  }

  async delete(options: FileDeleteOptions, signal: AbortSignal): Promise<FileDeleteResult> {
    const fullPath = await this.resolvePath(options.path);
    return serializeMutation(fullPath, async () => {
      signal.throwIfAborted();
      await this.checkCondition(fullPath, options.path, options.condition, signal);
      try {
        await fs.unlink(fullPath);
        return { path: options.path, deleted: true };
      } catch (error) {
        if (isErrnoCode(error, 'ENOENT')) {
          return { path: options.path, deleted: false };
        }
        throw error;
      }
    });
  }

  async entry(options: FileEntryOptions, signal: AbortSignal): Promise<FileEntryResult> {
    const file = await this.read({ path: options.path }, signal);
    return {
      hash: file.hash,
      path: file.path,
    };
  }

  async exists(options: FileExistsOptions, signal: AbortSignal): Promise<FileExistsResult> {
    signal.throwIfAborted();
    const fullPath = await this.resolvePath(options.path);
    try {
      await fs.stat(fullPath);
      return { path: options.path, exists: true };
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) {
        return { path: options.path, exists: false };
      }
      throw error;
    }
  }

  async find(options: FileFindOptions, signal: AbortSignal): Promise<FileFindResult> {
    signal.throwIfAborted();
    // Use the shared matcher for ClickHouse-compatible `!` and `exclude` rules.
    // Recursive enumeration includes dot-directories and starts at the narrowest
    // directory shared by the positive patterns.
    const patternOptions = {
      patterns: options.patterns ?? [DEFAULT_FIND_PATTERN],
      exclude: options.exclude,
    };
    const matches = createPathMatcher(patternOptions);
    const root = patternEnumerationRoot(patternOptions);
    const relPaths = (await this.enumerateFiles(root)).filter(
      (relPath) => matches(relPath) && !this.hides(relPath),
    );

    const items = await Promise.all(
      relPaths.map(async (relPath): Promise<FileFindResultItem | null> => {
        // Enumeration excludes linked and hidden paths.
        const fullPath = path.join(this.cwd, ...relPath.split('/'));
        const entry = await this.readResolved(fullPath, relPath, signal).catch((err) => {
          if (FileNotFoundError.is(err)) {
            return undefined;
          }
          throw err;
        });
        return entry ? { entry: { path: entry.path, hash: entry.hash } } : null;
      }),
    );

    return { items: items.filter((item): item is FileFindResultItem => item !== null) };
  }

  /**
   * Every regular file under `cwd`'s `root` subdirectory (`''` for all of
   * `cwd`), as cwd-relative `/`-separated paths, dotfiles included. A missing
   * root — or a root path that is actually a file, which can happen when a
   * pattern's literal directory doesn't exist as one — enumerates nothing.
   */
  private async enumerateFiles(root: string): Promise<string[]> {
    const base = root === '' ? this.cwd : path.join(this.cwd, ...root.split('/'));
    // `readdir` follows a link at `base`, so skip linked roots before walking.
    if (await passesThroughSymbolicLink(this.cwd, base)) {
      return [];
    }
    const entries = await fs
      .readdir(base, { recursive: true, withFileTypes: true })
      .catch((error: unknown) => {
        if (isErrnoCode(error, 'ENOENT') || isErrnoCode(error, 'ENOTDIR')) {
          return [];
        }
        throw error;
      });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(this.cwd, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
      );
  }

  async search(options: FileSearchOptions, signal: AbortSignal): Promise<FileSearchResult> {
    signal.throwIfAborted();
    const candidates: string[] = [];
    // Exclude links so the search does not enter linked directories.
    for await (const entry of fs.glob(DEFAULT_FIND_PATTERN, {
      cwd: this.cwd,
      withFileTypes: true,
      exclude: (candidate) => candidate.isSymbolicLink(),
    })) {
      const relPath = path.relative(this.cwd, path.join(entry.parentPath, entry.name));
      if (entry.isFile() && !this.hides(relPath.split(path.sep).join('/'))) {
        candidates.push(relPath);
      }
    }

    const items = await Promise.all(
      candidates.map(async (relPath): Promise<FileSearchResultItem | null> => {
        // Binary files carry no searchable text.
        if (contentKindForPath(relPath) === 'binary') {
          return null;
        }
        const contents = await fs
          .readFile(path.join(this.cwd, relPath), { encoding: 'utf-8', signal })
          .catch(() => null);
        if (contents === null || !contents.includes(options.match)) {
          return null;
        }
        return {
          entry: { path: relPath, hash: hashFileContents({ string: contents }) },
        };
      }),
    );

    return { items: items.filter((item): item is FileSearchResultItem => item !== null) };
  }

  async bulk(
    ops: FileOperation[],
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResultSuccess[]>;
  async bulk(
    ops: FileOperation[],
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResult[]>;
  async bulk(
    ops: FileOperation[],
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResult[]> {
    const results = await Promise.all(
      ops.map(async (op): Promise<FileBulkOperationResult> => {
        try {
          if ('write' in op) {
            return { success: { write: await this.write(op.write, signal) } };
          }
          if ('delete' in op) {
            return { success: { delete: await this.delete(op.delete, signal) } };
          }
          if ('read' in op) {
            return { success: { read: await this.read(op.read, signal) } };
          }
          if ('find' in op) {
            return { success: { find: await this.find(op.find, signal) } };
          }
          if ('entry' in op) {
            return { success: { entry: await this.entry(op.entry, signal) } };
          }
          if ('exists' in op) {
            return { success: { exists: await this.exists(op.exists, signal) } };
          }
          return { success: { search: await this.search(op.search, signal) } };
        } catch (error) {
          return { error: error instanceof Error ? error : new Error(String(error)) };
        }
      }),
    );

    if (throwOnError) {
      throwBulkErrors(results);
    }

    return results;
  }

  /**
   * The absolute path of `relPath`.
   *
   * @throws {PathOutsideWorkingDirectoryError} when the path leaves `cwd`.
   * @throws {UnservedPathError} when the path is hidden.
   * @throws {SymbolicLinkPathError} when a segment below `cwd` is a symbolic link.
   */
  private async resolvePath(relPath: string): Promise<string> {
    const fullPath = path.resolve(this.cwd, relPath);
    if (fullPath !== this.cwd && !fullPath.startsWith(this.cwd + path.sep)) {
      throw new PathOutsideWorkingDirectoryError(relPath);
    }
    // Checked on the resolved path, so `a/../.env` is refused like `.env`.
    if (this.hides(path.relative(this.cwd, fullPath).split(path.sep).join('/'))) {
      throw new UnservedPathError(relPath);
    }
    if (await passesThroughSymbolicLink(this.cwd, fullPath)) {
      throw new SymbolicLinkPathError(relPath);
    }
    return fullPath;
  }

  private async readResolved(
    fullPath: string,
    relPath: string,
    signal: AbortSignal,
  ): Promise<FileReadResult> {
    return withHash({
      path: relPath,
      contents: await this.readContents(fullPath, relPath, signal),
    });
  }

  private hides(relPath: string): boolean {
    return relPath !== '' && this.hidden !== null && this.hidden(relPath);
  }

  private async readContents(
    fullPath: string,
    relPath: string,
    signal: AbortSignal,
  ): Promise<FileContents> {
    try {
      if (contentKindForPath(relPath) === 'binary') {
        const buffer = await fs.readFile(fullPath, { signal });
        return { binary: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) };
      }
      return { string: await fs.readFile(fullPath, { encoding: 'utf-8', signal }) };
    } catch (error) {
      if (isErrnoCode(error, 'ENOENT')) {
        throw new FileNotFoundError(`File not found: ${relPath}`);
      }
      throw error;
    }
  }

  private async readHash(fullPath: string, signal: AbortSignal): Promise<string | null> {
    try {
      const contents = await this.readContents(fullPath, path.relative(this.cwd, fullPath), signal);
      return hashFileContents(contents);
    } catch (error) {
      if (FileNotFoundError.is(error) || isErrnoCode(error, 'ENOENT')) {
        return null;
      }
      throw error;
    }
  }

  private async checkCondition(
    fullPath: string,
    relPath: string,
    condition: Condition,
    signal: AbortSignal,
  ): Promise<void> {
    if ('always' in condition) {
      return;
    }
    const currentHash = await this.readHash(fullPath, signal);
    if ('ifMatch' in condition) {
      const expected = condition.ifMatch;
      if (currentHash !== expected) {
        throw new StaleContentError(relPath, expected, currentHash);
      }
      return;
    }
    // `ifAbsent`: a live file at the path fails the create with `expected: null`.
    if (currentHash !== null) {
      throw new StaleContentError(relPath, null, currentHash);
    }
  }
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === code
  );
}
