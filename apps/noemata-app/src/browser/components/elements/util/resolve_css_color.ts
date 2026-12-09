import memoize from 'lodash-es/memoize.js';

/**
 * Resolve a CSS colour that may reference theme custom properties
 * (`var(--chakra-colors-fg)`, and whatever those resolve to in turn) to a
 * concrete value, for the renderers that need a real colour rather than a
 * reference: Canvas 2D, and any luminance maths.
 *
 * The browser does the resolving — the value is set on a throwaway probe inside
 * the element whose cascade should apply, and read back off `getComputedStyle`.
 * Hand-parsing `var()` would cover only the syntax it was written against;
 * this handles nested references, `color-mix()`, `light-dark()` and named
 * colours alike, and always answers in `rgb(…)` form.
 *
 * The same trick `waterfall_minimap.tsx` and `use_editor_theme.ts` use for
 * Canvas 2D and Monaco; those predate this module and still carry their own copy.
 */
export function resolveCssColor(container: Element, color: string): string | null {
  const probe = document.createElement('div');
  probe.style.display = 'none';
  probe.style.color = color;
  container.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved === '' ? null : resolved;
}

/**
 * A {@link resolveCssColor} bound to one container, memoized — a chart resolves
 * the same handful of theme tokens once per colour rather than once per datum.
 * Build a fresh one per render pass: the cache is only sound for as long as the
 * cascade it read from is unchanged.
 */
export function createCssColorResolver(container: Element): (color: string) => string | null {
  return memoize((color: string) => resolveCssColor(container, color));
}
