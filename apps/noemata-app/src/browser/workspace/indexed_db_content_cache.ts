import type { FileScope } from '@noemata/cwd/file_layer';
import type { Tree, TreeEntry } from '@noemata/cwd/file_layer/tree';
import type { File, FileEntry } from '@noemata/cwd/file_system';
import { hashFileContents } from '@noemata/cwd/file_system';
import type { FileContentCache } from '@noemata/cwd/layered/content_cache';
import type { RevisionTreeCache } from '@noemata/cwd-api-client/revision_tree_cache.ts';

const DATABASE = 'noemata-file-contents-v1';
/** Version 2 adds the `trees` store. */
const DATABASE_VERSION = 2;
/** The number of revision listings kept per origin. Storing one more evicts the least recently used listing. */
const MAX_TREES = 16;
let authenticationGeneration = 0;
interface AccessRecord {
  key: string;
  bytes: number;
  accessed: number;
}
interface TreeRecord {
  key: string;
  tree: Tree<TreeEntry>;
  accessed: number;
}
interface IndexedDBContentCacheOptions {
  scope: string;
  signal: AbortSignal;
  maxBytes: number;
  maxEntryBytes: number;
  factory: IDBFactory | null;
}

/**
 * Caches file contents by path and hash, and the listings of pinned revisions,
 * in one IndexedDB database. Signing in or out deletes the database. The file
 * contents of all workspace scopes share one origin-wide byte budget. A failed
 * IndexedDB operation disables the cache, and its reads then find nothing.
 */
export class IndexedDBContentCache implements FileContentCache, RevisionTreeCache {
  private readonly authenticationGeneration = authenticationGeneration;
  private connection: Promise<IDBDatabase | null> | null = null;
  private disabled = false;
  private readonly onAbort = () => this.dispose();
  private readonly options: IndexedDBContentCacheOptions;

  constructor(options: IndexedDBContentCacheOptions) {
    this.options = options;
    options.signal.addEventListener('abort', this.onAbort, { once: true });
  }

  async getMany(entries: readonly FileEntry[], signal: AbortSignal): Promise<(File | null)[]> {
    const empty = entries.map(() => null);
    const scope = this.options.scope;
    return await this.transaction('readonly', signal, (transaction) => {
      const requests = entries.map((entry) =>
        transaction.objectStore('files').get(this.key(scope, entry)),
      );
      return () =>
        requests.map((request, index) => {
          const file = request.result as File | undefined;
          const entry = entries[index]!;
          if (
            !file ||
            file.path !== entry.path ||
            file.hash !== entry.hash ||
            hashFileContents(file.contents) !== entry.hash
          ) {
            return null;
          }
          return file;
        });
    }).then((files) => {
      if (files) {
        void this.touch(
          scope,
          files.filter((file): file is File => file !== null),
          signal,
        );
      }
      return files ?? empty;
    });
  }

  async putMany(files: readonly File[], signal: AbortSignal): Promise<void> {
    const scope = this.options.scope;
    const accepted = files.flatMap((file) => {
      const key = this.key(scope, file);
      const bytes =
        key.length * 2 +
        256 +
        ('string' in file.contents
          ? file.contents.string.length * 2
          : file.contents.binary.byteLength);
      return bytes <= Math.min(this.options.maxEntryBytes, this.options.maxBytes)
        ? [{ key, bytes, file }]
        : [];
    });
    if (!accepted.length) {
      return;
    }
    await this.transaction('readwrite', signal, (transaction) => {
      const access = transaction.objectStore('access');
      const contents = transaction.objectStore('files');
      const all = access.getAll();
      const onRecords = () => {
        const records = new Map(
          (all.result as AccessRecord[]).map((record) => [record.key, record]),
        );
        for (const { key, bytes, file } of accepted) {
          const record = { key, bytes, accessed: Date.now() };
          records.set(key, record);
          access.put(record);
          contents.put(file, key);
        }
        let bytes = [...records.values()].reduce((sum, record) => sum + record.bytes, 0);
        for (const record of [...records.values()].sort((a, b) => a.accessed - b.accessed)) {
          if (bytes <= this.options.maxBytes) {
            break;
          }
          access.delete(record.key);
          contents.delete(record.key);
          bytes -= record.bytes;
        }
      };
      all.onsuccess = onRecords;
      return () => true;
    });
  }

  async getTree(
    revision: string,
    scope: FileScope,
    signal: AbortSignal,
  ): Promise<Tree<TreeEntry> | null> {
    const key = this.treeKey(revision, scope);
    const record = await this.transaction('readwrite', signal, (transaction) => {
      const store = transaction.objectStore('trees');
      const request = store.get(key);
      const onFound = () => {
        const found = request.result as TreeRecord | undefined;
        if (found) {
          store.put({ ...found, accessed: Date.now() });
        }
      };
      request.onsuccess = onFound;
      return () => (request.result as TreeRecord | undefined) ?? null;
    });
    return record?.tree ?? null;
  }

  async putTree(
    revision: string,
    scope: FileScope,
    tree: Tree<TreeEntry>,
    signal: AbortSignal,
  ): Promise<void> {
    const key = this.treeKey(revision, scope);
    await this.transaction('readwrite', signal, (transaction) => {
      const store = transaction.objectStore('trees');
      store.put({ key, tree, accessed: Date.now() } satisfies TreeRecord);
      const all = store.getAll();
      const onRecords = () => {
        const records = (all.result as TreeRecord[]).sort((a, b) => b.accessed - a.accessed);
        for (const record of records.slice(MAX_TREES)) {
          store.delete(record.key);
        }
      };
      all.onsuccess = onRecords;
      return () => true;
    });
  }

  dispose(): void {
    this.disabled = true;
    this.options.signal.removeEventListener('abort', this.onAbort);
    void this.connection?.then((database) => database?.close());
  }

  private key(scope: string, entry: FileEntry): string {
    return JSON.stringify([scope, entry.path, entry.hash]);
  }

  private treeKey(revision: string, scope: FileScope): string {
    return JSON.stringify([this.options.scope, revision, scope.patterns, scope.exclude]);
  }

  private async touch(scope: string, files: File[], signal: AbortSignal): Promise<void> {
    if (!files.length) {
      return;
    }
    await this.transaction('readwrite', signal, (transaction) => {
      const store = transaction.objectStore('access');
      for (const file of files) {
        const request = store.get(this.key(scope, file));
        const onRecord = () => {
          const record = request.result as AccessRecord | undefined;
          if (record) {
            store.put({ ...record, accessed: Date.now() });
          }
        };
        request.onsuccess = onRecord;
      }
      return () => true;
    });
  }

  private open(): Promise<IDBDatabase | null> {
    if (this.unavailable() || !this.options.factory) {
      return Promise.resolve(null);
    }
    this.connection ??= new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.disabled = true;
        resolve(null);
      }, 500);
      try {
        const request = this.options.factory!.open(DATABASE, DATABASE_VERSION);
        const onUpgradeNeeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains('files')) {
            database.createObjectStore('files');
          }
          if (!database.objectStoreNames.contains('access')) {
            database.createObjectStore('access', { keyPath: 'key' });
          }
          if (!database.objectStoreNames.contains('trees')) {
            database.createObjectStore('trees', { keyPath: 'key' });
          }
        };
        request.onupgradeneeded = onUpgradeNeeded;
        const onFailure = () => {
          clearTimeout(timeout);
          this.disabled = true;
          resolve(null);
        };
        request.onerror = request.onblocked = onFailure;
        const onOpen = () => {
          clearTimeout(timeout);
          const database = request.result;
          const onVersionChange = () => this.dispose();
          database.onversionchange = onVersionChange;
          if (this.unavailable()) {
            database.close();
            resolve(null);
          } else {
            resolve(database);
          }
        };
        request.onsuccess = onOpen;
      } catch {
        clearTimeout(timeout);
        this.disabled = true;
        resolve(null);
      }
    });
    return this.connection;
  }

  private unavailable(): boolean {
    return (
      this.disabled ||
      this.options.signal.aborted ||
      this.authenticationGeneration !== authenticationGeneration
    );
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    signal: AbortSignal,
    enqueue: (transaction: IDBTransaction) => () => T,
  ): Promise<T | null> {
    const database = await this.open();
    if (!database || this.unavailable() || signal.aborted) {
      return null;
    }
    try {
      return await new Promise<T | null>((resolve) => {
        const transaction = database.transaction(['files', 'access', 'trees'], mode);
        const abort = () => {
          try {
            transaction.abort();
          } catch {
            /* Already completed. */
          }
        };
        const timeout = setTimeout(abort, 500);
        signal.addEventListener('abort', abort, { once: true });
        this.options.signal.addEventListener('abort', abort, { once: true });
        const finish = (result: T | null) => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          this.options.signal.removeEventListener('abort', abort);
          resolve(result);
        };
        const onFailure = () => {
          this.dispose();
          finish(null);
        };
        transaction.onabort = transaction.onerror = onFailure;
        let result: () => T;
        try {
          result = enqueue(transaction);
        } catch {
          abort();
          this.dispose();
          finish(null);
          return;
        }
        const onComplete = () => {
          try {
            finish(result());
          } catch {
            this.dispose();
            finish(null);
          }
        };
        transaction.oncomplete = onComplete;
      });
    } catch {
      this.dispose();
      return null;
    }
  }
}

/** Invalidates existing cache instances and requests deletion of persisted plaintext. */
export function clearBrowserFileContents(): void {
  authenticationGeneration++;
  try {
    globalThis.indexedDB?.deleteDatabase(DATABASE);
  } catch {
    /* Storage may be unavailable. */
  }
}
