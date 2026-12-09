import { useEffect, useState } from 'react';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';

/**
 * Per-node reserved heights, persisted so a frame's reservable containers
 * can hold their eventual footprint on reload — keyed by the stable
 * `SnapshotNode.id`, bucketed by the frame container's width (heights are
 * width-dependent). One storage entry holds the whole frame's map; the
 * in-memory map is the source of truth during a session, loaded once and
 * overwritten with real measurements on settle.
 *
 * The bucket tracks the frame's *own* rendered width, not the viewport —
 * opening a side panel narrows the frame (reflowing grids taller) without
 * changing `window.innerWidth`, so a viewport bucket would let the tall
 * panel-open heights bleed into the wide panel-closed layout and leave a
 * container stuck holding too-tall reserved space.
 *
 * TODO(storage): localStorage is the wrong long-term home — it has no
 * eviction/TTL/cap, so one key per (frameId × widthBucket) accumulates
 * forever and can eventually trip the origin quota (whose failure
 * `localStorageStore.set` swallows, silently breaking other features'
 * persistence). sessionStorage / a plain in-memory cache are too
 * short-lived to be worth it. Move to IndexedDB, or an LRU wrapper around
 * localStorage with a bounded entry count.
 */
type ReservationMap = Record<string, number>;

/** Coarse width bucket so minor resizes don't fragment the cache. */
const BUCKET_PX = 160;

function widthBucket(width: number): number {
  return Math.max(1, Math.round(width / BUCKET_PX));
}

function storageKey(frameId: string, bucket: number): string {
  return `noemata:frame-reservations:${frameId}:${bucket}`;
}

/**
 * Bucket the frame container's measured width. Falls back to the viewport
 * until the container has been measured (and in SSR), which only affects which
 * reservations apply on the first pre-measurement render — the persisted
 * heights still land under the correct container bucket.
 */
export function useWidthBucket(containerWidth: number | null | undefined): number {
  const resolved =
    containerWidth != null
      ? containerWidth
      : typeof window === 'undefined'
        ? BUCKET_PX
        : window.innerWidth;
  return widthBucket(resolved);
}

export interface Reservations {
  /** Reserved height (px) for a node id, or `undefined` if not yet measured. */
  get(id: string): number | undefined;
  /**
   * Measure every `[data-reserve-id]` element's content (or the element
   * itself, with `data-reserve-self`) under `root` and persist any changed
   * heights. The renderer calls this after the frame settles and when its
   * width bucket changes. Each call uses one DOM pass and at most one
   * localStorage write.
   */
  recordFromDom(root: HTMLElement | null): void;
}

/**
 * Holds the live reservation map outside React's tracked state so it can be
 * mutated freely (measured on settle). Reloads its map when the frame or
 * width bucket changes.
 */
class ReservationStore implements Reservations {
  private frameId: string | null = null;
  private bucket = 1;
  private map = new Map<string, number>();

  configure(frameId: string | null, bucket: number): void {
    if (this.frameId === frameId && this.bucket === bucket) {
      return;
    }
    this.frameId = frameId;
    this.bucket = bucket;
    this.map = frameId
      ? new Map(
          Object.entries(
            localStorageStore.get<ReservationMap>(storageKey(frameId, bucket), () => ({})),
          ),
        )
      : new Map();
  }

  get = (id: string): number | undefined => this.map.get(id);

  recordFromDom = (root: HTMLElement | null): void => {
    if (!this.frameId || !root) {
      return;
    }
    let changed = false;
    for (const el of root.querySelectorAll<HTMLElement>('[data-reserve-id]')) {
      const id = el.dataset.reserveId;
      if (!id) {
        continue;
      }
      // Measure the content child, not the wrapper — the wrapper carries a
      // reserved `min-height` that would otherwise inflate the reading. An
      // element marked `data-reserve-self` (an inspect boundary) carries no
      // reservation and is measured itself.
      const measured = el.dataset.reserveSelf !== undefined ? el : (el.firstElementChild ?? el);
      // Transient states (empty/placeholder) opt out via `data-reserve-skip`:
      // recording their short height would clobber the block's real settled
      // footprint, so the next load would under-reserve.
      if (measured instanceof HTMLElement && measured.dataset.reserveSkip !== undefined) {
        continue;
      }
      const height = Math.round(measured.getBoundingClientRect().height);
      if (height > 0 && this.map.get(id) !== height) {
        this.map.set(id, height);
        changed = true;
      }
    }
    if (changed) {
      localStorageStore.set(storageKey(this.frameId, this.bucket), Object.fromEntries(this.map));
    }
  };
}

/**
 * Load the persisted reservation map for `frameId` at the current width
 * bucket and expose read/record helpers. The synchronous initial load (the
 * store is cached) means reserved heights are available on the very first
 * render. A `null`/absent `frameId` disables persistence.
 *
 * `containerWidth` is the frame's own rendered width (see {@link useWidthBucket});
 * pass `null`/omit to fall back to the viewport width.
 */
export function useReservations(
  frameId: string | null,
  containerWidth?: number | null,
): Reservations {
  const bucket = useWidthBucket(containerWidth);
  const [store] = useState(() => {
    const created = new ReservationStore();
    created.configure(frameId, bucket);
    return created;
  });
  useEffect(() => {
    store.configure(frameId, bucket);
  }, [store, frameId, bucket]);
  return store;
}
