/**
 * Cached value and read time, or consecutive failure count and last failure
 * time, for one table. Times use epoch milliseconds. A read that answers no
 * value leaves no entry.
 */
type Entry<T> = { value: T; readAt: number } | { failures: number; failedAt: number };

/** What one deployment revision has read, and the tables asked for at it. */
interface Generation<T> {
  /** The revision the reads belong to, or `null` before the first revision is known. */
  revision: string | null;
  entries: Map<string, Entry<T>>;
  /** The tables whose value is being read again. */
  refreshing: Set<string>;
  tables: Set<string>;
  /** Settles when `tables` have been read at this revision; reads the ones not yet asked for in one call. */
  read: (tables: readonly string[]) => Promise<void>;
  /** Settles when the tables the previous revision knew have been read again. */
  ready: Promise<void>;
}

export interface RevisionTableCacheOptions<T> {
  /**
   * Reads what is known about each of `tables`, in order; `undefined` when
   * there is nothing to know about a table.
   */
  read(tables: readonly string[]): Promise<ReadonlyArray<T | undefined>>;
  /** Called when a read rejects. Rejected tables have no value until a later read succeeds. */
  onError(tables: readonly string[], error: unknown): void;
  /**
   * How long `value` may be answered before it is read again, in
   * milliseconds, or `null` to keep it for the revision.
   */
  maxAgeMs(value: T): number | null;
  /**
   * Delay before retrying a table without a value after `failures` consecutive
   * failed reads, in milliseconds.
   */
  retryAfterMs(failures: number): number;
  /** The current time, in epoch milliseconds. */
  now(): number;
}

/**
 * A value per physical table, read once per table per deployment revision.
 * The tables of one {@link prepare} are read in one call.
 * {@link setRevision} starts a new revision, which reads again every table the
 * previous revision was asked for. {@link get} answers from the previous
 * revision until those reads have settled, so a compile never sees a revision
 * with only some of the previous revision's values. A value with a maximum
 * age (`maxAgeMs`) is read again in the background by the first {@link get}
 * after that age has passed, and {@link get} answers the old value until the
 * read settles. A table whose read failed has no value, and the first
 * {@link get} after `retryAfterMs` has passed reads it again in the
 * background.
 */
export class RevisionTableCache<T> {
  readonly #options: RevisionTableCacheOptions<T>;
  /** The newest revision; {@link prepare} reads into it. */
  #latest: Generation<T>;
  /** The revision {@link get} answers from: the newest whose re-reads have settled. */
  #current: Generation<T>;

  constructor(options: RevisionTableCacheOptions<T>) {
    this.#options = options;
    this.#latest = this.#generation(null, []);
    this.#current = this.#latest;
  }

  /**
   * Returns the value of `table` at the current revision. Starts a read of
   * `table` in the background when the value is older than its maximum age,
   * or when the table's last read failed at least its retry delay ago.
   */
  get(table: string): T | undefined {
    const generation = this.#current;
    const entry = generation.entries.get(table);
    if (entry === undefined) {
      return undefined;
    }
    const nowMs = this.#options.now();
    if ('failures' in entry) {
      if (nowMs - entry.failedAt >= this.#options.retryAfterMs(entry.failures)) {
        this.#refresh(generation, table);
      }
      return undefined;
    }
    const maxAgeMs = this.#options.maxAgeMs(entry.value);
    if (maxAgeMs !== null && nowMs - entry.readAt >= maxAgeMs) {
      this.#refresh(generation, table);
    }
    return entry.value;
  }

  /** Reads `table` again into `generation`, once at a time. */
  #refresh(generation: Generation<T>, table: string): void {
    if (generation.refreshing.has(table)) {
      return;
    }
    generation.refreshing.add(table);
    const { entries } = generation;
    void this.#options
      .read([table])
      .then(
        ([value]) => {
          if (value === undefined) {
            entries.delete(table);
          } else {
            entries.set(table, { value, readAt: this.#options.now() });
          }
        },
        (error: unknown) => {
          this.#options.onError([table], error);
          // A value whose re-read failed is answered for another maximum age.
          const entry = entries.get(table);
          entries.set(
            table,
            entry !== undefined && 'value' in entry
              ? { value: entry.value, readAt: this.#options.now() }
              : { failures: (entry?.failures ?? 0) + 1, failedAt: this.#options.now() },
          );
        },
      )
      .finally(() => {
        generation.refreshing.delete(table);
      });
  }

  /**
   * Reads `tables` at the newest revision, once per revision; resolves when
   * {@link get} can answer for them. A failed read settles with no value.
   */
  async prepare(tables: readonly string[]): Promise<void> {
    const generation = this.#latest;
    for (const table of tables) {
      generation.tables.add(table);
    }
    await generation.ready;
    await generation.read(tables);
    this.#promote(generation);
  }

  /**
   * Moves to `revision`. The first revision adopts what was read before it,
   * since nothing older exists to replace. A later one reads every table
   * again in the background and replaces the current values once all have
   * settled; the same revision again does nothing.
   */
  setRevision(revision: string): void {
    const latest = this.#latest;
    if (latest.revision === revision) {
      return;
    }
    if (latest.revision === null) {
      latest.revision = revision;
      return;
    }
    const next = this.#generation(revision, [...latest.tables]);
    this.#latest = next;
    void next.ready.then(() => this.#promote(next));
  }

  #promote(generation: Generation<T>): void {
    if (this.#latest === generation) {
      this.#current = generation;
    }
  }

  #generation(revision: string | null, tables: readonly string[]): Generation<T> {
    const entries = new Map<string, Entry<T>>();
    // Each table's read at this revision, settled or in flight; a read never rejects.
    const reads = new Map<string, Promise<void>>();
    const read = async (asked: readonly string[]): Promise<void> => {
      const unread = [...new Set(asked)].filter((table) => !reads.has(table));
      if (unread.length > 0) {
        const batch = this.#options.read(unread).then(
          (answers) =>
            unread.forEach((table, index) => {
              const value = answers[index];
              if (value !== undefined) {
                entries.set(table, { value, readAt: this.#options.now() });
              }
            }),
          (error: unknown) => {
            this.#options.onError(unread, error);
            const failedAt = this.#options.now();
            for (const table of unread) {
              entries.set(table, { failures: 1, failedAt });
            }
          },
        );
        for (const table of unread) {
          reads.set(table, batch);
        }
      }
      await Promise.all(asked.map((table) => reads.get(table)));
    };
    const ready = read(tables);
    return {
      revision,
      entries,
      refreshing: new Set(),
      tables: new Set(tables),
      read,
      ready,
    };
  }
}
