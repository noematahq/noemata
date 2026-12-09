import type { ReadableContext } from '../context/readable_context.ts';
import { getCurrentHooks } from './hooks_context.ts';

/**
 * Returns the current `ReadableContext` for the active reducer.
 * Use this to access the raw context object for direct lookups
 * or as a memoization dependency that changes when context scope changes.
 */
export function useReadableContext(): ReadableContext {
  return getCurrentHooks().context;
}
