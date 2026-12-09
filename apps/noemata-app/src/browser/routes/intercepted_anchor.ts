import { isPlainPrimaryClick } from './is_plain_primary_click.ts';

/**
 * The same-origin anchor an uncancelled plain primary click follows, or `null`
 * when the click is not one the app handles: a modified or cancelled click, a
 * click outside an anchor, an anchor without an `href`, a download, a link
 * into another browsing context (`target="_blank"`), or another origin,
 * which includes schemes such as `mailto:`. The anchor's URL parts are
 * resolved by the browser, so relative hrefs resolve against the current page.
 */
export function interceptedAnchor(event: MouseEvent): HTMLAnchorElement | null {
  if (!isPlainPrimaryClick(event)) {
    return null;
  }
  const anchor = event.target instanceof Element ? event.target.closest('a') : null;
  if (
    anchor === null ||
    !anchor.hasAttribute('href') ||
    anchor.hasAttribute('download') ||
    (anchor.target && anchor.target !== '_self') ||
    anchor.origin !== window.location.origin
  ) {
    return null;
  }
  return anchor;
}
