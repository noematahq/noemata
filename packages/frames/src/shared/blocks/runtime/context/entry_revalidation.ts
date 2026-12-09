import { defer } from '@noemata/std/defer.ts';
import { createContextKey } from './context_key.ts';

/** A block zone or another context entry that depends on this entry's value. */
export interface RevalidationDependent {
  /**
   * Called when a re-execution of an entry this dependent reads begins.
   * `finished` resolves when that execution delivers, fails, or is replaced.
   */
  revalidate(finished: Promise<void>): void;
}

/**
 * Tracks re-executions of a context entry declared by a `Context`.
 *
 * When an `extend` query replaces a delivered result, its dependents suspend
 * over stale output until the query finishes. Dependencies between entries
 * forward re-executions to readers of derived values.
 */
export class EntryRevalidation implements RevalidationDependent {
  private readonly dependents = new Set<RevalidationDependent>();
  private readonly inFlight = new Set<Promise<void>>();
  private delivered = false;

  /**
   * Whether a query published under this entry has delivered a result since
   * the entry was declared. The result stays in the entry's slot across query
   * replacements, so a replacement query revalidates it too.
   */
  get hasResult(): boolean {
    return this.delivered;
  }

  markResult(): void {
    this.delivered = true;
  }

  /** Marks the entry as re-executing and returns a function that ends the execution. */
  begin(): () => void {
    const execution = defer<void>();
    this.revalidate(execution.asPromise());
    return execution.resolve;
  }

  /**
   * Forwards an execution to every dependent. An execution already in flight
   * here is ignored, so a diamond among entries reaches each dependent once.
   */
  revalidate(finished: Promise<void>): void {
    if (this.inFlight.has(finished)) {
      return;
    }
    this.inFlight.add(finished);
    void finished.then(() => {
      this.inFlight.delete(finished);
    });
    for (const dependent of this.dependents) {
      dependent.revalidate(finished);
    }
  }

  /**
   * Registers a dependent. A dependent attached while an execution is in
   * flight is told about that execution at once.
   */
  attach(dependent: RevalidationDependent): void {
    if (this.dependents.has(dependent)) {
      return;
    }
    this.dependents.add(dependent);
    for (const finished of this.inFlight) {
      dependent.revalidate(finished);
    }
  }

  detach(dependent: RevalidationDependent): void {
    this.dependents.delete(dependent);
  }

  /**
   * Drops every dependent. Executions in flight are ended by the query
   * subscriptions that started them.
   */
  dispose(): void {
    this.dependents.clear();
  }
}

/**
 * Identifies the `extend` entry whose query is compiling, so re-execution
 * suspends the entry's readers instead of the declaring block.
 */
export const EntryRevalidationContext = createContextKey<EntryRevalidation>('EntryRevalidation');
