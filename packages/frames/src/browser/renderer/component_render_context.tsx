import { createContext } from 'react';
import type { Engine } from '../../shared/blocks/runtime/engine.ts';
import type { Registry } from '../../shared/blocks/runtime/registry.ts';
import type { AnyComponent } from '../components/component.ts';

/**
 * Per-node reserved heights, persisted across reloads and keyed by stable
 * {@link SnapshotNode.id}. Used to hold a container's slot at its remembered
 * height while its data-bound descendants are still loading, so late-resolving
 * data doesn't shift the layout. Heights are measured and persisted on settle.
 */
interface ReservationCache {
  /** Reserved height (px) for a node id, or `undefined` if not yet measured. */
  get(id: string): number | undefined;
}

export interface ComponentRenderContextValue {
  engine: Engine;
  registry: Registry<AnyComponent>;
  /** Frame id used to scope persisted reservations; `null` disables them. */
  frameId: string | null;
  /** Persisted per-node reserved heights. */
  reservations: ReservationCache;
  /**
   * True once the render stream has gone quiet (the whole frame has settled).
   * Reserved `min-height`s are applied only while this is `false` — they hold a
   * container's footprint through first-load/progressive resolution, then
   * release at settle so a later layout change (e.g. closing a side panel)
   * can't leave a stale height stuck on now-live content.
   */
  stable: boolean;
  /**
   * Keeps `stable` false until the returned release function runs. Taken by
   * components whose DOM is still changing outside the engine.
   */
  holdStable: () => () => void;
}

export const ComponentRenderContext = createContext<ComponentRenderContextValue | null>(null);
