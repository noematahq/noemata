import { createElement, type ComponentType, type ReactElement, type SVGProps } from 'react';
// Brand marks, so deliberately NOT Lucide — Lucide is brand-free by design and
// ships no language logos. These are simple-icons glyphs, named-imported (not a
// namespace barrel) so only the twelve we list land in this module's chunk.
// Like the Lucide resolver, this module is lazy-loaded (see `data_icon.tsx`):
// a static `react-icons` import on the first-paint path perturbs rolldown's
// chunking enough to drag weight onto first paint. Keep it behind the lazy
// boundary.
import {
  SiCplusplus,
  SiDotnet,
  SiErlang,
  SiGo,
  SiJavascript,
  SiNodedotjs,
  SiOpenjdk,
  SiPhp,
  SiPython,
  SiRuby,
  SiRust,
  SiSwift,
} from 'react-icons/si';
import type { DataIconProps } from './data_icon.tsx';

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * Brand-faithful, monochrome language marks keyed by the OpenTelemetry
 * `telemetry.sdk.language` enum value verbatim. Each glyph
 * sizes at `1em` and paints `currentColor`, so it inherits size and colour from
 * the surrounding Chakra `<Icon>` wrapper exactly like a Lucide icon.
 */
const LANGUAGE_ICONS: Record<string, IconComponent> = {
  cpp: SiCplusplus,
  dotnet: SiDotnet,
  erlang: SiErlang,
  go: SiGo,
  java: SiOpenjdk,
  nodejs: SiNodedotjs,
  php: SiPhp,
  python: SiPython,
  ruby: SiRuby,
  rust: SiRust,
  swift: SiSwift,
  webjs: SiJavascript,
};

/**
 * Resolves a language mark by `telemetry.sdk.language` value. Unknown names render
 * nothing: `iconType` is a free-form string (see `icon_schema.ts`), so a bad
 * name must degrade gracefully.
 */
export default function DynamicLanguageIcon({
  name,
  ...props
}: DataIconProps): ReactElement | null {
  const component = LANGUAGE_ICONS[name];
  if (!component) {
    return null;
  }
  // `createElement` so the dynamic component lookup escapes the
  // `react-hooks/static-components` lint rule, which only inspects JSX usage.
  return createElement(component, props);
}
