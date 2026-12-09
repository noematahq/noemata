import { ViewResolutionError } from './view_resolution_error.ts';

/** A view build of `frame` that waits for the view of its import `name`. */
interface ImportWait {
  frame: string;
  name: string;
}

/**
 * The imports that view builds in flight wait for. Builds in flight are
 * shared between their importers, so a build that waits for an import which
 * already waits for it, directly or through other imports, would never
 * settle. Every import cycle shows here, including one between frames on
 * different import paths.
 */
export class ImportWaits {
  readonly #waits = new Set<ImportWait>();

  /**
   * Loads the view of `name`, which the build of `frame` imports, and records
   * the wait until the load settles. Throws a `cyclic_frame` error, without
   * calling `load`, when `name` already waits for `frame`.
   */
  wait<T>(frame: string, name: string, load: () => Promise<T>): Promise<T> {
    const cycle = this.#path(name, frame, new Set());
    if (cycle !== null) {
      throw new ViewResolutionError({ kind: 'cyclic_frame', frame: name, path: [frame, ...cycle] });
    }
    return this.#waiting({ frame, name }, load);
  }

  async #waiting<T>(wait: ImportWait, load: () => Promise<T>): Promise<T> {
    this.#waits.add(wait);
    try {
      return await load();
    } finally {
      this.#waits.delete(wait);
    }
  }

  /** The frames from `from` to `to` along recorded waits, or `null` when `from` doesn't wait for `to`. */
  #path(from: string, to: string, visited: Set<string>): string[] | null {
    if (from === to) {
      return [to];
    }
    visited.add(from);
    for (const wait of this.#waits) {
      if (wait.frame === from && !visited.has(wait.name)) {
        const rest = this.#path(wait.name, to, visited);
        if (rest !== null) {
          return [from, ...rest];
        }
      }
    }
    return null;
  }
}
