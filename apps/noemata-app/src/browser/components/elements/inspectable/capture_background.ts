/**
 * `background-color` computes to exactly this when unset — the `transparent`
 * keyword is defined as it, and the resolved value always serializes in
 * `rgb()`/`rgba()` form.
 */
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/**
 * Whether a computed `background-color` actually paints. The empty string is
 * what an element outside the document computes to: no style at all, rather
 * than a color.
 */
function paints(color: string): boolean {
  return color !== '' && color !== TRANSPARENT;
}

/**
 * The color a screenshot of `element` should be painted on: the nearest
 * background actually visible behind it. An inspectable wrapper is itself
 * transparent, so capturing it without this yields a PNG with a see-through
 * background — unreadable the moment it's pasted onto a surface whose theme
 * differs from the one it was taken in.
 *
 * `undefined` when nothing up to `<html>` paints a background, which leaves the
 * capture transparent rather than guessing a light or dark fill.
 */
export function resolveCaptureBackground(element: HTMLElement): string | undefined {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (paints(color)) {
      return color;
    }
  }
  return undefined;
}
