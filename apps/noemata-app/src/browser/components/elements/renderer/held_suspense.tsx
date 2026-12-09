import { Suspense, type ReactNode } from 'react';
import { useRenderHold } from '@noemata/frames/browser/renderer/use_render_hold.ts';

/**
 * A Suspense boundary that keeps the surrounding frame renderer from reporting
 * `stable` while it shows `fallback`. Use it for every Suspense boundary under
 * the element components, so `noemata screenshot` waits for the suspended
 * content.
 */
export function HeldSuspense({
  fallback = null,
  children,
}: {
  fallback?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <>
          {fallback}
          <RenderHold />
        </>
      }
    >
      {children}
    </Suspense>
  );
}

function RenderHold(): null {
  useRenderHold(true);
  return null;
}
