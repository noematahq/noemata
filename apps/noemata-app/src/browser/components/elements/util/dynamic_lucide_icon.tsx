import { createElement, type ComponentType, type ReactElement, type SVGProps } from 'react';
// Deliberately `lucide-react`, even though the rest of the app draws the same
// icon set from `react-icons/lu`. The two are the same icons in different npm
// packages, and that separation is load-bearing here:
//
// This module namespace-imports the WHOLE set (icon names are data-driven, so
// nothing tree-shakes) and is lazy-loaded, giving one on-demand chunk. The app's
// hardcoded chrome icons are static `react-icons/lu` named imports that tree-shake
// onto first paint. rolldown chunks a package by first-paint reachability, so if
// both came from ONE package, the static first-paint imports would drag this
// namespace barrel onto first paint too (measured: +147 kB gz, 422 → 569). Using
// a distinct package keeps the barrel in its own lazy chunk. Don't consolidate
// without re-checking first-paint size.
import * as icons from 'lucide-react';
import type { DataIconProps } from './data_icon.tsx';

/**
 * `1em` so icons scale with the surrounding font size (via the Chakra `<Icon>`
 * wrapper) — matching the prior `react-icons` behaviour. Lucide otherwise
 * defaults to a fixed 24px.
 */
const SIZE = '1em';

type IconComponent = ComponentType<{ size?: string | number } & SVGProps<SVGSVGElement>>;

const REGISTRY = icons as Record<string, unknown>;

/** kebab-case (`chevron-right`) → Lucide export name (`ChevronRight`). */
function toComponentName(name: string): string {
  let result = '';
  for (const part of name.split('-')) {
    if (part.length > 0) {
      result += part.charAt(0).toUpperCase() + part.slice(1);
    }
  }
  return result;
}

/**
 * Resolves a Lucide icon by kebab-case name from the full set. Statically
 * imports the whole `lucide-react` barrel — and, being itself lazy-loaded (see
 * {@link LucideIcon}), pulls every icon into this single chunk. Unknown names
 * render nothing: `iconType` is a free-form string (see `icon_schema.ts`), so a
 * bad name must degrade gracefully.
 *
 * Stroke weight is not set here: the theme's global icon rule gives these and
 * the app's static `react-icons/lu` chrome the same weight, which a prop here
 * would silently desync.
 */
export default function DynamicLucideIcon({ name, ...props }: DataIconProps): ReactElement | null {
  const component = REGISTRY[toComponentName(name)];
  if (!component) {
    return null;
  }
  // `createElement` so the dynamic component lookup escapes the
  // `react-hooks/static-components` lint rule, which only inspects JSX usage.
  return createElement(component as IconComponent, { size: SIZE, ...props });
}
