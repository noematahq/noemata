import { defaultIfEmpty, filter, firstValueFrom, map, takeUntil, timer } from 'rxjs';
import type { Engine } from '../blocks/runtime/engine.ts';

/**
 * Resolves `true` when the engine settles. Resolves `false` when `timeoutMs`
 * elapses or the engine is disposed first.
 */
export function waitForSettled(engine: Engine, timeoutMs: number): Promise<boolean> {
  if (engine.buildSnapshot().settled) {
    return Promise.resolve(true);
  }
  // Zone task completion invalidates the zone and schedules a render. Check
  // whether the engine settled after each render completes.
  return firstValueFrom(
    engine.renderComplete$.pipe(
      filter(() => engine.buildSnapshot().settled),
      map(() => true),
      takeUntil(timer(timeoutMs)),
      defaultIfEmpty(false),
    ),
  );
}
