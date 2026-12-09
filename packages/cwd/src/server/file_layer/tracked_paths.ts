import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { NOEMATA_DIR } from '../../shared/file_store/file_store_consts.ts';

export const TRACKED_PATHS_FILE = `${NOEMATA_DIR}/tracked.json`;

/** Version 1 recorded paths only, so it has no tracked revision. */
interface TrackedPathsFile {
  version: 1 | 2;
  revision?: string | null;
  paths: Record<string, { contentHash: string | null }>;
}

/** The contents of `.data/tracked.json`. */
export interface TrackedState {
  /**
   * The revision whose versions the checkout has for paths the draft did not
   * change. `null` until a fetch, update, or publication records a revision.
   */
  revision: string | null;
  /** The base hash of each tracked path, or `null` for a deletion without a known base. */
  paths: Map<string, string | null>;
}

/** Stores the tracked revision and the published paths of a disk draft in `.data/tracked.json`. */
export class TrackedPaths {
  private readonly file: string;

  constructor(cwd: string) {
    this.file = resolve(cwd, TRACKED_PATHS_FILE);
  }

  /**
   * Reads the tracked state. A missing file, invalid JSON, or an unsupported
   * version reads as no tracked revision and no tracked paths.
   */
  async read(): Promise<TrackedState> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return { revision: null, paths: new Map() };
      }
      throw error;
    }
    let parsed: Partial<TrackedPathsFile>;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { revision: null, paths: new Map() };
    }
    if (
      (parsed.version !== 1 && parsed.version !== 2) ||
      typeof parsed.paths !== 'object' ||
      parsed.paths === null
    ) {
      return { revision: null, paths: new Map() };
    }
    return {
      revision: typeof parsed.revision === 'string' ? parsed.revision : null,
      paths: new Map(
        Object.entries(parsed.paths).map(([path, entry]) => [path, entry.contentHash]),
      ),
    };
  }

  /** Applies `change` to the tracked state and writes it unless `change` returns `false`. */
  async update(change: (state: TrackedState) => boolean | void): Promise<void> {
    const state = await this.read();
    if (change(state) !== false) {
      await this.write(state);
    }
  }

  async write(state: TrackedState): Promise<void> {
    const contents: TrackedPathsFile = {
      version: 2,
      revision: state.revision,
      paths: Object.fromEntries(
        [...state.paths]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([path, contentHash]) => [path, { contentHash }]),
      ),
    };
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(contents, null, 2)}\n`);
    await rename(temporary, this.file);
  }
}
