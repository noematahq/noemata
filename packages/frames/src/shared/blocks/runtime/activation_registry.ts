import { of } from 'rxjs';
import type { Context } from './context/context.ts';
import { createContextKey } from './context/context_key.ts';

/**
 * A mounted block whose trigger embeds a surface that a headless run can
 * open. `useTriggerableSelection` registers each activator.
 */
export interface RegisteredActivation {
  /**
   * Identity of the trigger, unique within the engine. A block can register
   * several triggers (a timeline's events, captions and overflow cap), so the
   * node id alone does not identify one.
   */
  id: string;
  /** Engine node id of the activator block. */
  nodeId: string;
  /**
   * Opens the surface for a representative datum (a table's first row, a
   * waffle's first cell, a button's click). Returns `false` when the block
   * has nothing to activate, such as a table with no rows.
   */
  activate(): boolean;
  /** Closes the surface and clears the selection. */
  deactivate(): void;
}

/**
 * Stores mounted activators in registration order. A headless render seeds a
 * registry on the engine root, then opens each surface after the page settles
 * so the surface body renders and its errors are reported. The app does not
 * seed a registry.
 */
export class ActivationRegistry {
  private readonly entries = new Map<string, RegisteredActivation>();

  /** Adds `entry` and returns the function that removes it. */
  register(entry: RegisteredActivation): () => void {
    this.entries.set(entry.id, entry);
    return () => {
      if (this.entries.get(entry.id) === entry) {
        this.entries.delete(entry.id);
      }
    };
  }

  /** The activators currently mounted. */
  list(): RegisteredActivation[] {
    return [...this.entries.values()];
  }
}

/**
 * Identity-based key for the registry, seeded at the engine root by
 * {@link seedActivationRegistry}. Absent in the app.
 */
export const ActivationRegistryContext = createContextKey<ActivationRegistry>('ActivationRegistry');

/** Seeds `registry` on an engine's root context. */
export function seedActivationRegistry(rootContext: Context, registry: ActivationRegistry): void {
  rootContext.set(ActivationRegistryContext, of(registry));
}
