/**
 * Cross-process coordination for work that must be dispatched exactly once per
 * key — scheduled workflow occurrences, the leases guarding their runs, and
 * create-only file writes.
 *
 * Claims deduplicate dispatch; leases bound concurrent execution. Callers must
 * condition durable publication on the admission revision, since a paused
 * process can outlive its lease. Values are that publication boundary: small
 * durable texts replaced by compare-and-swap on their content hash.
 *
 * Claim keys, lease keys, and value keys are separate namespaces: a backend may
 * store them apart, and {@link Coordinator.read} answers for claims only.
 *
 * Every operation takes the caller's lifetime as a signal: a distributed
 * backend issues network statements, and an aborted caller (a scheduler
 * shutting down, a request that disconnected) must not leave one in flight.
 * `null` is the explicit choice where the calling path has no lifetime to
 * offer (the file store's bulk API); a backend rejects an already-aborted
 * signal before doing anything.
 */
export interface Coordinator {
  /** Values that exist; an absent key has no entry. Values do not expire. */
  readValues(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>>;

  /** Every value whose key starts with `prefix`. */
  listValues(prefix: string, signal: AbortSignal | null): Promise<Map<string, string>>;

  /**
   * Writes each value whose key passes its `expectedHash` test, atomically per
   * key. Returns the keys whose write is confirmed. A backend may confirm by
   * reading the value back, so two writers that set the same value from the
   * same prior value both see it confirmed; values must differ between
   * competing transitions. Throws `CoordinatorPartialWriteError` when the
   * write fails after the backend confirms some keys. Other errors do not
   * report which keys may have been written.
   */
  compareAndSwap(
    writes: readonly CoordinatorValueWrite[],
    signal: AbortSignal | null,
  ): Promise<Set<string>>;
  /**
   * Create-only: store `value` under `key` iff the key is absent or its
   * previous claim has expired. Exactly one of any set of concurrent claimants
   * wins. The TTL is the dedupe horizon — after it passes, the key is
   * claimable again.
   */
  claim(key: string, value: string, options: ClaimOptions): Promise<ClaimOutcome>;

  /**
   * {@link claim} for many keys at once, each judged on its own — the outcome
   * map answers for every key given, and one key being held never affects
   * another's.
   *
   * Exists because a distributed backend charges per statement, not per key:
   * claiming N keys one at a time is N round trips, while a backend that can
   * read and create in sets does it in a fixed few. Callers that create many
   * things at once (a batch of create-only file writes) use this; a caller
   * with one key uses {@link claim}.
   *
   * The outcome map has one entry per **distinct** key, so a key given twice
   * is claimed once — under the first value — and answers once. A caller that
   * needs two values judged against each other is asking two questions and
   * makes two calls.
   */
  claimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    options: ClaimOptions,
  ): Promise<Map<string, ClaimOutcome>>;

  /**
   * Drop the claim on `key` iff it still holds `value` — the winner handing
   * back a dedupe horizon it no longer needs (the guarded work landed, or
   * failed and may be retried). A claim held under another value, or none,
   * is a no-op.
   */
  unclaim(key: string, value: string, signal: AbortSignal | null): Promise<void>;

  /** {@link unclaim} for many keys at once — see {@link claimMany} for why. */
  unclaimMany(
    claims: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal | null,
  ): Promise<void>;

  /**
   * Acquire, renew, or take over the lease on `key` for `holder`. Acquiring a
   * free lease (absent, released, or expired — including the holder's own
   * expired tenure) starts a new tenure under a higher fencing token; renewing
   * a live tenure extends it without changing the token unless `minimumSeq`
   * explicitly raises it above a token recovered from durable state.
   */
  lease(key: string, holder: string, options: LeaseOptions): Promise<LeaseOutcome>;

  /**
   * {@link lease} for many keys at once under one holder, each judged on its
   * own — the outcome map answers for every distinct key given, and one key
   * held by someone else never affects another's tenure.
   *
   * Exists for the same reason as {@link claimMany}: a dispatcher leasing a
   * pull's worth of workflows, and a heartbeat renewing every key an instance
   * holds, are each one question for the whole set. A caller with one key
   * uses {@link lease}.
   */
  leaseMany(
    keys: readonly string[],
    holder: string,
    options: LeaseOptions,
  ): Promise<Map<string, LeaseOutcome>>;

  /**
   * Relinquish `holder`'s lease on `key`. A mismatched or absent holder is a
   * no-op. The fencing sequence survives release, so a later acquire continues
   * it rather than restarting.
   */
  release(key: string, holder: string, signal: AbortSignal | null): Promise<void>;

  /** {@link release} for many keys at once under one holder — see {@link leaseMany} for why. */
  releaseMany(keys: readonly string[], holder: string, signal: AbortSignal | null): Promise<void>;

  /**
   * Current claim values by key; absent and expired keys are omitted. For
   * status surfaces only — never a substitute for claiming.
   */
  read(keys: readonly string[], signal: AbortSignal | null): Promise<Map<string, string>>;

  /**
   * Drop entries no correctness path can consult again: claims and leases
   * whose expiry lies more than `retainMs` in the past. Returns how many were
   * removed. The retention margin is what keeps a released lease's fencing
   * seq alive for stale-holder rejection — callers pass a horizon past every
   * record that could still fence against a key, whether the key is used
   * once (a run's) or for as long as its subject lives (a workflow's). A durable backend accumulates one row
   * per occurrence claim forever without this; callers run it from periodic
   * housekeeping. Concurrency-safe by the same argument as claims themselves:
   * a swept key reads as absent, which every operation already handles, and
   * the journal — never coordination state — is what recovery consults.
   */
  sweep(retainMs: number, signal: AbortSignal | null): Promise<number>;
}

export interface CoordinatorValueWrite {
  /** A relative file path; a value is the text of the file at that path. */
  key: string;
  /**
   * Lowercase hex SHA-256 of the UTF-8 value the key must hold, which is the
   * file-content hash of that value. `null` requires the key to be absent.
   */
  expectedHash: string | null;
  value: string;
}

export interface ClaimOptions {
  /** How long the claim dedupes, in milliseconds. Must be positive. */
  ttlMs: number;
  /** The caller's lifetime, or `null` where the calling path has none. */
  signal: AbortSignal | null;
}

export interface LeaseOptions {
  /** How long the tenure holds without renewal, in milliseconds. Must be positive. */
  ttlMs: number;
  /** The caller's lifetime, or `null` where the calling path has none. */
  signal: AbortSignal | null;
  /** Per-key inclusive fencing floors recovered from durable records; omitted keys start at 1. */
  minimumSeq?: ReadonlyMap<string, number>;
}

/**
 * External variant: `won` iff this call created the claim. `lost.current` is
 * the winning value, or `null` when a backend loses the race but cannot
 * observe the winner (a distributed backend's read-after can miss a claim that
 * expired in the gap; the local backend always observes it).
 */
export type ClaimOutcome = { won: {} } | { lost: { current: string | null } };

/**
 * External variant: `held.seq` is the fencing token — it strictly increases
 * with every new tenure on a key (takeover, re-acquisition after expiry or
 * release) and across explicit increases of `minimumSeq`; ordinary renewals
 * preserve it. A floor never takes a live lease from another holder. `lost.holder` is
 * the current holder, or `null` when the backend cannot observe it.
 */
export type LeaseOutcome = { held: { seq: number } } | { lost: { holder: string | null } };

/** Reject fencing floors that cannot be represented as positive integer tokens. */
export function assertValidLeaseFloors(floors: LeaseOptions['minimumSeq']): void {
  for (const floor of floors?.values() ?? []) {
    if (!Number.isSafeInteger(floor) || floor < 1) {
      throw new RangeError(`A fencing floor must be a positive safe integer, got ${floor}`);
    }
  }
}

/** Shared input guard: every backend rejects a non-positive TTL the same way. */
export function assertValidTtl(ttlMs: number): void {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError(
      `A coordination TTL must be a positive number of milliseconds, got ${ttlMs}`,
    );
  }
}

/** Shared input guard: every backend rejects a negative or non-finite sweep retention the same way. */
export function assertValidRetention(retainMs: number): void {
  if (!Number.isFinite(retainMs) || retainMs < 0) {
    throw new RangeError(`A sweep retention must be a non-negative number, got ${retainMs}`);
  }
}

/** Shared entry guard: an operation under an already-aborted lifetime never starts. */
export function throwIfAborted(signal: AbortSignal | null): void {
  signal?.throwIfAborted();
}
