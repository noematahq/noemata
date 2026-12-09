import { useContext } from 'react';
import { ComponentRenderContext } from './component_render_context.tsx';

export function useComponentRenderContext() {
  const context = useContext(ComponentRenderContext);
  if (!context) {
    throw new Error(
      'ComponentRenderContext is not available. Wrap your tree in <RuntimeRenderer>.',
    );
  }
  return context;
}
