import { distinctUntilChanged, type Observable } from 'rxjs';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import type { Context } from './context/context.ts';
import { createContextKey } from './context/context_key.ts';

/**
 * Whether queries expand their window to the bucket grid before they are
 * compiled; see `expandToBucketGrid`.
 *
 * Unseeded means no rounding. The app and headless renders (`runFrame`) seed
 * it. A workflow run leaves it unseeded and queries its occurrence window.
 *
 * Identity-based and seeded at the engine root, never through a
 * `@block/context` extend map.
 */
export const TimerangeRoundingContext = createContextKey<boolean>('TimerangeRounding');

/**
 * Seed {@link TimerangeRoundingContext} on an engine's root context. Queries
 * below it re-lower when `enabled$` emits, so a host can back it with a user
 * setting.
 */
export function seedTimerangeRounding(rootContext: Context, enabled$: Observable<boolean>): void {
  rootContext.set(
    TimerangeRoundingContext,
    enabled$.pipe(distinctUntilChanged(), abortableShareReplay()),
  );
}
