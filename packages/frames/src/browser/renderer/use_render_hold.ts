import { useContext, useEffect } from 'react';
import { ComponentRenderContext } from './component_render_context.tsx';

/**
 * Keeps the surrounding frame renderer from reporting `stable` while `active`
 * is true. Releases the hold when `active` turns false or the component
 * unmounts. Outside a frame renderer, such as in the app's navigation bar,
 * there is no `stable` state and the hook does nothing.
 */
export function useRenderHold(active: boolean): void {
  const holdStable = useContext(ComponentRenderContext)?.holdStable;
  useEffect(() => (active && holdStable ? holdStable() : undefined), [active, holdStable]);
}
