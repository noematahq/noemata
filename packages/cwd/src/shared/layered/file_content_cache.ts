import type { File, FileEntry } from '../file_system/file.ts';

/** Reads and stores file contents by path and hash in asynchronous batches. */
export interface FileContentCache {
  /** Results keep the order of `entries`; `null` marks a miss. */
  getMany(entries: readonly FileEntry[], signal: AbortSignal): Promise<(File | null)[]>;
  putMany(files: readonly File[], signal: AbortSignal): Promise<void>;
}

export interface MemoryFileContentCacheOptions {
  maxBytes: number;
  /** Maximum size of one file to retain, in bytes. */
  maxEntryBytes: number;
}

/** A least-recently-used cache in process memory, bounded by the byte size of the contents. */
export class MemoryFileContentCache implements FileContentCache {
  private readonly files = new Map<string, { file: File; bytes: number }>();
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private bytes = 0;

  constructor(options: MemoryFileContentCacheOptions) {
    this.maxBytes = options.maxBytes;
    this.maxEntryBytes = options.maxEntryBytes;
  }

  async getMany(entries: readonly FileEntry[], signal: AbortSignal): Promise<(File | null)[]> {
    signal.throwIfAborted();
    return entries.map((entry) => {
      const key = contentKey(entry);
      const cached = this.files.get(key);
      if (cached === undefined) {
        return null;
      }
      // A Map iterates in insertion order, so re-inserting marks the entry as most recently used.
      this.files.delete(key);
      this.files.set(key, cached);
      return cached.file;
    });
  }

  async putMany(files: readonly File[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    for (const file of files) {
      const key = contentKey(file);
      const bytes =
        'string' in file.contents
          ? file.contents.string.length * 2
          : file.contents.binary.byteLength;
      if (bytes > this.maxEntryBytes || this.files.has(key)) {
        continue;
      }
      this.files.set(key, { file, bytes });
      this.bytes += bytes;
    }
    for (const [key, cached] of this.files) {
      if (this.bytes <= this.maxBytes) {
        break;
      }
      this.files.delete(key);
      this.bytes -= cached.bytes;
    }
  }
}

export function contentKey(entry: FileEntry): string {
  return `${entry.path}\0${entry.hash}`;
}
