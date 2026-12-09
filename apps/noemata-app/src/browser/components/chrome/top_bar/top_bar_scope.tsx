import { useContext, useEffect } from 'react';
import { DepthContext, useStores } from './top_bar_hooks.ts';

/**
 * Registers a breadcrumb entry at the current nesting depth.
 *
 * Nesting `TopBarScope` components builds up the breadcrumb trail
 * automatically — depth is tracked via `DepthContext` so each scope just
 * declares its own label and optional link; the renderer handles the rest.
 *
 * Each registrar owns the `href` and `label`; the renderer handles presentation.
 *
 * @example
 * ```tsx
 * <TopBarScope label="Frames" href="/@frames">
 *   <TopBarScope label="My Frame">
 *     {/* renders: Frames > My frame *\/}
 *   </TopBarScope>
 * </TopBarScope>
 * ```
 */
export function TopBarScope({
  label,
  href,
  children,
}: {
  label: string;
  href?: string;
  children: React.ReactNode;
}) {
  const { crumbs } = useStores();
  const depth = useContext(DepthContext);

  useEffect(() => {
    crumbs.set(depth, { label, href });
    return () => crumbs.delete(depth);
  }, [crumbs, depth, label, href]);

  return <DepthContext.Provider value={depth + 1}>{children}</DepthContext.Provider>;
}
