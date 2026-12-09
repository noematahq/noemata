import type { ReactNode } from 'react';
import { TintedSurfaceContext, type TintedSurface } from './tinted_surface.ts';

/** Provides `surface` to the children, or renders them alone without one. */
export function TintedSurfaceProvider({
  surface,
  children,
}: {
  surface: TintedSurface | null;
  children: ReactNode;
}) {
  return surface === null ? (
    children
  ) : (
    <TintedSurfaceContext.Provider value={surface}>{children}</TintedSurfaceContext.Provider>
  );
}
