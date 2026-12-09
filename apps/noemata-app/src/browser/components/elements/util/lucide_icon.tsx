import { lazy, type ReactElement } from 'react';
import { HeldSuspense } from '../renderer/held_suspense.tsx';
import type { LazyDataIconProps } from './data_icon.tsx';
import { isCuratedLucideIconName } from './curated_lucide_icon_names.ts';

const DynamicCuratedLucideIcon = lazy(() => import('./dynamic_curated_lucide_icon.tsx'));
const DynamicLucideIcon = lazy(() => import('./dynamic_lucide_icon.tsx'));

/**
 * Render a Lucide icon by kebab-case identifier (e.g. `chevron-right`) — the
 * open-ended, data-driven form authored in frame data (`iconType` on
 * `@element/icon` / `@element/button`). Because the name isn't known at build
 * time, the icon loads from a lazy chunk on first use and is cached afterward.
 * Names in `CURATED_LUCIDE_ICON_NAMES` load from a chunk of about a hundred
 * icons. Other names load from the full icon set. Unknown names render nothing.
 *
 * **Use this component for names that are unknown at build time.** The full set
 * is 603 kB (118 kB brotli). A hardcoded name here can load all ~1900 icons
 * when the component first renders. Use a static `react-icons/lu` import for
 * fixed names; that path tree-shakes and leaves the lazy chunks unfetched. The
 * `@noemata/eslint-plugin/no-lucide-icon-literal-name` ESLint rule enforces this
 * restriction. A static `lucide-react` import can pull the namespace barrel in
 * `dynamic_lucide_icon.tsx` onto first paint because both use the same package.
 */
export function LucideIcon({ name, fallback = null, ...props }: LazyDataIconProps): ReactElement {
  return (
    <HeldSuspense fallback={fallback}>
      {isCuratedLucideIconName(name) ? (
        <DynamicCuratedLucideIcon name={name} {...props} />
      ) : (
        <DynamicLucideIcon name={name} {...props} />
      )}
    </HeldSuspense>
  );
}
