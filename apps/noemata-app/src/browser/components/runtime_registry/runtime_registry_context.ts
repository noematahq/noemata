import { createContext } from 'react';
import type { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';

/**
 * The name the frame detail page registers its runtime under — the view the
 * user is primarily looking at. Notebooks (and other future surfaces) register
 * under their own ids alongside it.
 */
export const PRIMARY_RUNTIME_ID = 'primary';

/**
 * A runtime registered under a name, paired with the {@link Engine} driving it.
 *
 * This carries the engine handle, not view presentation. The reactive
 * "what frame is shown, and its title" signal lives in `CurrentFrameContext` —
 * kept separate for the same reason it is separate from `CurrentViewRegistry`:
 * that is a reactive UI value, this is a read-on-demand handle.
 */
export interface RegisteredRuntime {
  /** The name this runtime is registered under (e.g. {@link PRIMARY_RUNTIME_ID}). */
  id: string;
  /** The engine rendering this runtime's block tree. */
  engine: Engine;
}

/**
 * Name-keyed store of the live block-tree runtimes (engines) on the page. The
 * frame detail page registers its engine as {@link PRIMARY_RUNTIME_ID}; later
 * surfaces such as notebooks register their own engines alongside it, so a
 * single page can host several runtimes at once.
 *
 * Like {@link CurrentViewRegistry}, this is read on demand (not reactive) — a
 * consumer (e.g. an agent tool inspecting the rendered tree) calls {@link get}
 * or {@link list} at the moment it needs a runtime, so no re-render is involved.
 */
export class RuntimeRegistry {
  readonly #runtimes = new Map<string, Engine>();

  /**
   * Register `engine` under `id`, replacing any runtime already at that id.
   * Returns an unregister function that removes the entry — but only while it is
   * still the engine this call registered, so a late cleanup can't clobber a
   * newer runtime that has since claimed the same id.
   */
  register(id: string, engine: Engine): () => void {
    this.#runtimes.set(id, engine);
    return () => {
      if (this.#runtimes.get(id) === engine) {
        this.#runtimes.delete(id);
      }
    };
  }

  /** The engine registered under `id`, or `undefined` when none is. */
  get(id: string): Engine | undefined {
    return this.#runtimes.get(id);
  }

  /** Every registered runtime, in registration order. */
  list(): RegisteredRuntime[] {
    return [...this.#runtimes].map(([id, engine]) => ({ id, engine }));
  }
}

/** The registry instance; provided once by {@link RuntimeRegistryProvider}. */
export const RuntimeRegistryContext = createContext<RuntimeRegistry | null>(null);
