import {
  SCREENSHOT_BANNER,
  SCREENSHOT_BANNER_SITE,
} from '../../../../shared/render/screenshot_banner.ts';

/** Chakra emits every semantic color token as a CSS variable under this prefix. */
function readColor(styles: CSSStyleDeclaration, token: string): string {
  return styles.getPropertyValue(`--chakra-colors-${token}`).trim();
}

export interface AppendScreenshotBannerOptions {
  /** Device pixels the capture holds per CSS pixel. */
  dpr: number;
  /** Mark-and-wordmark asset for the current color mode. */
  logoSrc: string;
}

/**
 * Return a canvas holding the capture with the Noemata attribution strip below
 * it: the mark and wordmark on the left, the website on the right.
 *
 * The app composites rather than capturing a strip it rendered: "copy
 * screenshot" snapshots one block's DOM, and the page around that block has
 * nowhere to put a strip that belongs to the image. The `/render` route the CLI
 * drives renders the same strip as DOM (`screenshot_banner.tsx`); both read
 * {@link SCREENSHOT_BANNER}.
 *
 * Takes no `AbortSignal`, for the same reason `captureNodesImage` takes none:
 * the click that asked for the capture owns it, and the result has to reach
 * the clipboard even after the block has gone.
 */
export async function appendScreenshotBanner(
  capture: HTMLCanvasElement,
  { dpr, logoSrc }: AppendScreenshotBannerOptions,
): Promise<HTMLCanvasElement> {
  const composed = document.createElement('canvas');
  composed.width = capture.width;
  composed.height = capture.height + Math.round(SCREENSHOT_BANNER.height * dpr);
  const context = composed.getContext('2d');
  if (context === null) {
    // No 2D context means the browser could not back the canvas at all. The
    // capture itself is still good, so hand that back rather than losing it.
    return capture;
  }

  const logo = await loadImage(logoSrc);
  const styles = getComputedStyle(document.documentElement);

  context.drawImage(capture, 0, 0);
  // Everything below is laid out in CSS pixels, as the shared geometry states them.
  context.scale(dpr, dpr);
  const width = composed.width / dpr;
  const top = capture.height / dpr;
  const middle = top + SCREENSHOT_BANNER.height / 2;

  // `bg`, the same surface the DOM banner paints. Filling with the capture's
  // own background instead puts a `bg.muted` strip under a white panel, since
  // that is what a block sitting on the page resolves to.
  context.fillStyle = readColor(styles, 'bg');
  context.fillRect(0, top, width, SCREENSHOT_BANNER.height);
  context.fillStyle = readColor(styles, 'border-muted');
  context.fillRect(0, top, width, 1);

  const logoWidth = SCREENSHOT_BANNER.logoHeight * SCREENSHOT_BANNER.logoAspectRatio;
  context.drawImage(
    logo,
    SCREENSHOT_BANNER.paddingX,
    middle - SCREENSHOT_BANNER.logoHeight / 2,
    logoWidth,
    SCREENSHOT_BANNER.logoHeight,
  );

  // `--font-mono` is the one knob every font role in the theme routes through.
  const family = styles.getPropertyValue('--font-mono').trim();
  context.font = `${SCREENSHOT_BANNER.siteFontSize}px ${family || 'monospace'}`;
  context.fillStyle = readColor(styles, 'fg-muted');
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  const siteWidth = context.measureText(SCREENSHOT_BANNER_SITE).width;
  // A capture of a narrow block has no room for both, and the logo carries the
  // attribution on its own, so the site is dropped there.
  const fits = SCREENSHOT_BANNER.paddingX * 3 + logoWidth + siteWidth <= width;
  if (fits) {
    context.fillText(SCREENSHOT_BANNER_SITE, width - SCREENSHOT_BANNER.paddingX, middle);
  }

  return composed;
}

/** The logo as a decoded image, ready for `drawImage`. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener('load', () => resolve(image));
    image.addEventListener('error', () =>
      reject(new Error(`The screenshot banner could not load its logo from ${src}.`)),
    );
    image.src = src;
  });
}
