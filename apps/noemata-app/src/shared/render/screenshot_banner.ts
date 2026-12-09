/**
 * The Noemata attribution strip appended to a screenshot: the mark and
 * wordmark on the left, the website on the right.
 *
 * Lives in `shared/` because two surfaces draw it and `noemata screenshot` has
 * to know its height. The `/render` route renders it as DOM, so the CLI
 * emulates a viewport {@link SCREENSHOT_BANNER.height} taller than the
 * requested frame height and the strip lands below the frame. The app's "copy
 * screenshot" composites a PNG rather than capturing a page, so it draws the
 * same strip onto a canvas.
 */
export const SCREENSHOT_BANNER = {
  /** Total strip height, including its top border. */
  height: 36,
  /** Inset on both ends. The design system's `md` spacing token. */
  paddingX: 12,
  /** Rendered height of the mark-and-wordmark asset. */
  logoHeight: 16,
  /** `noemata-logo.svg`'s own 174×26 viewBox, which the height scales against. */
  logoAspectRatio: 174 / 26,
  /** Site type size. The design system's `xs` font size, as `caption` uses. */
  siteFontSize: 10,
} as const;

/** Where a reader can find the product. Rendered at the right of the strip. */
export const SCREENSHOT_BANNER_SITE = 'noemata.sh';

/** Mark-and-wordmark asset per color mode, served from the app's public root. */
export const SCREENSHOT_BANNER_LOGO = {
  light: '/noemata-logo.svg',
  dark: '/noemata-logo-white.svg',
} as const;
