import { expect, it } from 'vitest';
import type { File } from '../file_system/file.ts';
import { FileNotFoundError } from '../file_system/file_errors.ts';
import { hashFileContents } from '../file_system/file_hash.ts';
import type {
  FileBulkOperationResult,
  FileBulkOperationResultSuccess,
  FileFindOptions,
  FileFindResult,
  FileOperation,
} from '../file_system/file_operation.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { WorkingDirectory } from '../working_directory/working_directory.ts';
import { WorkingDirectoryLayer } from './working_directory_layer.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

function fileOf(path: string, text: string): File {
  const contents = { string: text };
  return { path, contents, hash: hashFileContents(contents) };
}

/** Holds `files` and runs `afterFind` once a `find` has listed them, as a concurrent writer would. */
class ChangingDirectory implements WorkingDirectory {
  private readonly files: Map<string, File>;
  private readonly afterFind: (files: Map<string, File>) => void;

  constructor(files: readonly File[], afterFind: (files: Map<string, File>) => void) {
    this.files = new Map(files.map((file) => [file.path, file]));
    this.afterFind = afterFind;
  }

  async find(options: FileFindOptions): Promise<FileFindResult> {
    const matches = createPathMatcher(options);
    const items = [...this.files.values()]
      .filter((file) => matches(file.path))
      .map(({ path, hash }) => ({ entry: { path, hash } }));
    this.afterFind(this.files);
    return { items };
  }

  bulk(
    operations: FileOperation[],
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResultSuccess[]>;
  bulk(
    operations: FileOperation[],
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResult[]>;
  async bulk(operations: FileOperation[]): Promise<FileBulkOperationResult[]> {
    return operations.map((operation): FileBulkOperationResult => {
      if (!('read' in operation)) {
        throw new Error('not used');
      }
      const file = this.files.get(operation.read.path);
      return file === undefined
        ? { error: new FileNotFoundError(operation.read.path) }
        : { success: { read: file } };
    });
  }

  read(): never {
    throw new Error('not used');
  }
  write(): never {
    throw new Error('not used');
  }
  delete(): never {
    throw new Error('not used');
  }
  entry(): never {
    throw new Error('not used');
  }
  exists(): never {
    throw new Error('not used');
  }
  search(): never {
    throw new Error('not used');
  }
}

it('lists each file with the contents and hash of its read and leaves out a deleted file', async () => {
  const directory = new ChangingDirectory(
    [fileOf('a/replaced.json', 'old'), fileOf('a/deleted.json', 'gone'), fileOf('b.json', 'b')],
    (files) => {
      files.set('a/replaced.json', fileOf('a/replaced.json', 'new'));
      files.delete('a/deleted.json');
    },
  );
  const layer = new WorkingDirectoryLayer({
    id: 'area',
    directory,
    scope: { patterns: ['a/**'], exclude: [] },
  });

  expect(await layer.listFiles({ patterns: ['**'], exclude: [] }, signal)).toEqual([
    fileOf('a/replaced.json', 'new'),
  ]);
});
