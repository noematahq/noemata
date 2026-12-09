import type { ReadableContext } from '../blocks/runtime/context/readable_context.ts';
import { ContextKeyNotFoundError } from '../blocks/runtime/context/context_errors.ts';
import { useAsyncValue } from '../blocks/runtime/hooks/use_async_value.ts';
import { useOptionalContext$ } from '../blocks/runtime/hooks/use_context.ts';
import { useMemo } from '../blocks/runtime/hooks/use_memo.ts';
import { useObservable } from '../blocks/runtime/hooks/use_observable.ts';
import { useReadableContext } from '../blocks/runtime/hooks/use_readable_context.ts';
import { TemplateRegistry, TemplateRegistryContext } from './template_registry.ts';

/** Restores the file scope of a serialized guide when it enters a render context. */
export function useOptionalTemplateRegistry(
  context?: ReadableContext,
): TemplateRegistry | undefined {
  const value = useAsyncValue(useObservable(useOptionalContext$(TemplateRegistryContext, context)));
  return useMemo(() => (value === undefined ? undefined : TemplateRegistry.from(value)), [value]);
}

export function useTemplateRegistry(context?: ReadableContext): TemplateRegistry {
  const ambient = useReadableContext();
  const registry = useOptionalTemplateRegistry(context);
  if (registry === undefined) {
    throw new ContextKeyNotFoundError(TemplateRegistryContext, context ?? ambient);
  }
  return registry;
}
