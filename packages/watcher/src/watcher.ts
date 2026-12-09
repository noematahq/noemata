import { realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { subscribe, type AsyncSubscription, type Event } from '@parcel/watcher';
import type { Logger } from '@noemata/telemetry/logger';
import { logWatchError, WatcherExclusionLimitError } from './watcher_errors.ts';

/**
 * A single coalesced filesystem change under a watched root.
 *
 * `type` mirrors `@parcel/watcher`'s vocabulary: a rename surfaces as a
 * `delete` of the old path plus a `create` of the new one.
 */
export interface WatchEvent {
  type: 'create' | 'update' | 'delete';
  /** Absolute path. */
  path: string;
  /** Path relative to the watched root, always forward-slashed. */
  relativePath: string;
}

export type WatchBatchListener = (events: WatchEvent[]) => void | Promise<void>;

export interface WatcherOptions {
  /**
   * Root-relative directories the native backend does not watch. On macOS,
   * these paths become FSEvents exclusions, so their events do not reach this
   * process. The root's `node_modules` and `.git` also count toward the
   * {@link MAX_EXCLUDED_DIRECTORIES} limit.
   */
  exclude?: readonly string[];
  /**
   * Extra ignore globs (picomatch syntax). Matches are never emitted. On
   * macOS, FSEvents still delivers their events, and this process filters
   * them out. `node_modules` and `.git` are ignored at every depth.
   */
  ignore?: string[];
  /** Quiet time in ms before a batch is flushed. Defaults to {@link DEFAULT_DEBOUNCE_MS}. */
  debounceMs?: number;
  /** Logger for backend errors (e.g. an actionable hint on watch-limit exhaustion). */
  logger?: Logger;
}

/** Heavy, machine-generated trees no watcher should ever descend. */
const ALWAYS_IGNORE = ['**/node_modules', '**/.git'];

/** The root-level copies of {@link ALWAYS_IGNORE}, excluded in the native backend. */
const ALWAYS_EXCLUDE = ['node_modules', '.git'];

/** FSEvents accepts at most 8 exclusion paths per stream. */
export const MAX_EXCLUDED_DIRECTORIES = 8;

const DEFAULT_DEBOUNCE_MS = 150;

/** Resolve symlinks in a path, falling back to the input if it doesn't exist yet. */
function canonicalize(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The native backend filters event paths (e.g. `node_modules/pkg.json`)
 * against the ignore globs, so a bare directory glob matching only the
 * directory wouldn't suppress events for files inside it. Pair every glob
 * with a `/**` subtree variant so the whole tree is pruned; a glob that
 * already targets files gains a harmless variant that matches nothing.
 */
function normalizeIgnore(globs: string[]): string[] {
  return globs.flatMap((glob) => (glob.endsWith('/**') ? [glob] : [glob, `${glob}/**`]));
}

/**
 * Recursively watch a directory and deliver coalesced batches of changes.
 *
 * Backed by `@parcel/watcher`, which uses one native handle for the whole
 * tree (FSEvents / inotify / ReadDirectoryChangesW) rather than a file
 * descriptor per directory — so large trees don't exhaust the fd budget
 * the way the old per-directory `fs.watch` backend did.
 *
 * Events are coalesced last-wins per path within a {@link WatcherOptions.debounceMs}
 * quiet window, then handed to `onBatch` as one array. `onBatch` calls are
 * serialized, so a slow handler is never re-entered with an overlapping batch.
 *
 * The watcher applies native exclusions and ignore globs before delivering
 * events. Consumers can apply finer filters, such as extension allowlists or
 * require-graph membership, inside `onBatch`. Each {@link WatchEvent} carries
 * the absolute `path` and root-relative `relativePath`.
 */
export class Watcher {
  private readonly root: string;
  /** Root-relative paths passed to the native backend by `@parcel/watcher`. */
  private readonly exclude: readonly string[];
  private readonly ignore: string[];
  private readonly debounceMs: number;
  private readonly logger: Logger | undefined;
  private readonly onBatch: WatchBatchListener;

  private subscription: AsyncSubscription | undefined;
  private readonly pending = new Map<string, WatchEvent>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(root: string, onBatch: WatchBatchListener, options: WatcherOptions = {}) {
    // Canonicalize: the native backend reports real paths (e.g. macOS
    // FSEvents resolves the `/var` → `/private/var` symlink), so the root
    // must match for `relative()` to yield clean in-tree paths.
    this.root = canonicalize(resolve(root));
    this.onBatch = onBatch;
    this.exclude = [...ALWAYS_EXCLUDE, ...(options.exclude ?? [])];
    if (this.exclude.length > MAX_EXCLUDED_DIRECTORIES) {
      throw new WatcherExclusionLimitError(this.root, this.exclude, MAX_EXCLUDED_DIRECTORIES);
    }
    this.ignore = normalizeIgnore([...ALWAYS_IGNORE, ...(options.ignore ?? [])]);
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.logger = options.logger;
  }

  /**
   * Arm the native watch. Resolves once the subscription is established,
   * so events for changes made after this point are guaranteed delivered.
   */
  async start(): Promise<void> {
    try {
      this.subscription = await subscribe(
        this.root,
        (error, events) => {
          if (error) {
            logWatchError(this.logger, this.root, error);
            return;
          }
          this.record(events);
        },
        // `@parcel/watcher` passes plain paths to the native backend and matches globs in this process.
        { ignore: [...this.exclude, ...this.ignore] },
      );
    } catch (error) {
      logWatchError(this.logger, this.root, error);
      throw error;
    }
  }

  /** Stop watching. Drops any un-flushed batch and awaits the in-flight flush. */
  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
    await this.subscription?.unsubscribe();
    this.subscription = undefined;
    await this.inflight;
  }

  private record(events: Event[]): void {
    if (this.stopped) {
      return;
    }
    for (const raw of events) {
      // Last-wins per path: collapses create→update→delete churn within
      // one quiet window into the final intent.
      this.pending.set(raw.path, {
        type: raw.type,
        path: raw.path,
        relativePath: relative(this.root, raw.path).split(sep).join('/'),
      });
    }
    if (this.pending.size > 0) {
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      const batch = [...this.pending.values()];
      this.pending.clear();
      this.inflight = this.inflight
        .then(() => this.onBatch(batch))
        .catch((error: unknown) => {
          this.logger?.error(error as Error, 'watcher batch handler failed');
        });
    }, this.debounceMs);
  }
}
