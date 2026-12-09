import { firstValueFrom } from 'rxjs';
import type { ContextKeyLike } from '../../../blocks/runtime/context/context_key.ts';
import type { ReadableContext } from '../../../blocks/runtime/context/readable_context.ts';
import type { Engine } from '../../../blocks/runtime/engine.ts';

/** Read the first value of a context key from its `value$` stream. */
async function readContextValue<T = unknown>(
  context: ReadableContext,
  key: ContextKeyLike<T>,
): Promise<T> {
  return firstValueFrom(context.value$(key));
}

/**
 * Read the current value of a key on the context declared by the
 * `@block/context` with the given `id`. Throws (via `getContextById`) when no
 * such context is registered.
 */
export async function readContextValueById<T = unknown>(
  engine: Engine,
  contextId: string,
  key: ContextKeyLike<T>,
): Promise<T> {
  return readContextValue(engine.getContextById(contextId), key);
}
