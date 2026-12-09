import { ensureError } from './error.ts';

/** One item's answer from a flush, aligned to the item it came from. */
type OperationOutcome<T> = { success: T } | { error: Error };

export interface OperationBufferOptions<In, Out> {
  /**
   * Perform the buffered operations as one call. Answers one outcome per
   * item, in order; a throw fails every item in the flush.
   */
  flush: (items: In[]) => Promise<ReadonlyArray<OperationOutcome<Out>>>;
  /**
   * Maximum number of items in one flush. Defaults to
   * {@link DEFAULT_MAX_OPERATIONS}.
   */
  maxOperations?: number;
  /**
   * Milliseconds from the first queued item until its flush. Defaults to `0`;
   * the flush runs in the next macrotask.
   */
  windowMs?: number;
}

export interface OperationBuffer<In, Out> {
  /** Queue one item; resolves with its own outcome once a flush carrying it settles. */
  push(item: In): Promise<Out>;
  /** Send whatever is queued now and wait for it, instead of at the end of the turn. */
  flush(): Promise<void>;
  /** Whether anything is queued or a flush is in progress. */
  readonly busy: boolean;
}

const DEFAULT_MAX_OPERATIONS = 256;

interface Pending<In, Out> {
  item: In;
  resolve: (value: Out) => void;
  reject: (error: Error) => void;
}

/**
 * Collect items queued within `windowMs` of the first item and send them in
 * one call, or flush sooner when `maxOperations` are queued. Flushes run in
 * parallel. With a zero window, the flush runs in the next macrotask. Each
 * item receives its own outcome; a thrown flush error rejects every item in
 * the batch.
 */
export function createOperationBuffer<In, Out>(
  options: OperationBufferOptions<In, Out>,
): OperationBuffer<In, Out> {
  const maxOperations = options.maxOperations ?? DEFAULT_MAX_OPERATIONS;
  if (!Number.isInteger(maxOperations) || maxOperations < 1) {
    throw new RangeError(`maxOperations must be a positive integer, got ${maxOperations}`);
  }
  const windowMs = options.windowMs ?? 0;
  if (!Number.isFinite(windowMs) || windowMs < 0) {
    throw new RangeError(`windowMs must be a non-negative number, got ${windowMs}`);
  }
  let pending: Array<Pending<In, Out>> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const inFlight = new Set<Promise<void>>();

  const send = async (batch: Array<Pending<In, Out>>): Promise<void> => {
    let outcomes: ReadonlyArray<OperationOutcome<Out>>;
    try {
      outcomes = await options.flush(batch.map((entry) => entry.item));
      if (outcomes.length !== batch.length) {
        throw new Error(
          `Flush answered ${outcomes.length} outcomes for ${batch.length} operations`,
        );
      }
      // An index loop: a sparse array's holes count toward its length and
      // are skipped by every callback iterator.
      for (let index = 0; index < batch.length; index++) {
        if (outcomes[index] === undefined) {
          throw new Error(`Flush left operation ${index} of ${batch.length} unanswered`);
        }
      }
    } catch (error) {
      const failure = ensureError(error);
      for (const entry of batch) {
        entry.reject(failure);
      }
      return;
    }
    batch.forEach((entry, index) => {
      const outcome = outcomes[index]!;
      if ('error' in outcome) {
        entry.reject(outcome.error);
      } else {
        entry.resolve(outcome.success);
      }
    });
  };

  const flushNow = (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.length === 0) {
      return Promise.resolve();
    }
    const batch = pending;
    pending = [];
    const sent = send(batch).finally(() => {
      inFlight.delete(sent);
    });
    inFlight.add(sent);
    return sent;
  };

  return {
    // eslint-disable-next-line @noemata/eslint-plugin/no-object-literal-accessor -- a buffer lasts as long as its owner; the scheduler creates three per process
    get busy() {
      return pending.length > 0 || inFlight.size > 0;
    },
    push(item) {
      return new Promise<Out>((resolve, reject) => {
        pending.push({ item, resolve, reject });
        if (pending.length >= maxOperations) {
          void flushNow();
          return;
        }
        timer ??= setTimeout(() => {
          timer = null;
          void flushNow();
        }, windowMs);
      });
    },
    async flush() {
      await flushNow();
      await Promise.all([...inFlight]);
    },
  };
}
