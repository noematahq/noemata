import { lazy, type ComponentPropsWithRef, type ReactElement, type ReactNode } from 'react';
import { HeldSuspense } from '../renderer/held_suspense.tsx';
import { isLanguageIconName } from './language_icon_names.ts';
import { LucideIcon } from './lucide_icon.tsx';

const DynamicLanguageIcon = lazy(() => import('./dynamic_language_icon.tsx'));

/**
 * Props forwarded to the rendered `<svg>`. Chakra's `Icon` passes its class
 * name, ref, and ARIA attributes to its child, so each resolver must preserve
 * those props for the glyph to receive the wrapper's size and color.
 */
export type DataIconProps = { name: string } & Omit<ComponentPropsWithRef<'svg'>, 'name'>;

/** {@link DataIconProps}, plus what renders while the icon's chunk loads (nothing by default). */
export type LazyDataIconProps = DataIconProps & { fallback?: ReactNode };

/**
 * Render an icon by its authored, data-driven name (`iconType` on
 * `@element/icon` / `@element/button`). An OpenTelemetry
 * `telemetry.sdk.language` value (`python`, `go`, …) resolves to a
 * brand-faithful language mark; everything else is a Lucide icon.
 *
 * The language icon set loads as a separate lazy chunk. Frames that do not
 * render language icons do not load that chunk.
 */
export function DataIcon({ name, fallback = null, ...props }: LazyDataIconProps): ReactElement {
  if (isLanguageIconName(name)) {
    return (
      <HeldSuspense fallback={fallback}>
        <DynamicLanguageIcon name={name} {...props} />
      </HeldSuspense>
    );
  }
  return <LucideIcon name={name} fallback={fallback} {...props} />;
}
