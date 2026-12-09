import type { CaptureResult } from '@zumer/snapdom';
import { appendScreenshotBanner } from './append_screenshot_banner.ts';
import { resolveCaptureBackground } from './capture_background.ts';
import { CAPTURE_EXCLUDE_ATTRIBUTE } from './capture_exclude.ts';
import { type CaptureLayout, layoutCaptures } from './capture_layout.ts';

/** CSS pixels between blocks in a composed image, and around them. */
const CAPTURE_GAP = 16;

export interface CaptureNodesImageOptions {
  /**
   * Mark-and-wordmark asset for the current color mode. `null` omits the banner.
   */
  logoSrc: string | null;
  /**
   * Device pixels per CSS pixel in the image. Defaults to
   * `window.devicePixelRatio || 1`.
   */
  dpr?: number;
  /**
   * Called after snapDOM has read the blocks from the page, including when
   * snapshot creation fails. Later layout changes do not alter the image.
   */
  onDOMRead?: () => void;
}

/**
 * Returns one PNG containing the rendered blocks and, when `logoSrc` is set, a
 * Noemata banner. The image uses `window.devicePixelRatio || 1` by default. A
 * capture omits nested blocks when it includes their outer block. Several
 * blocks are laid out by {@link layoutCaptures} with `CAPTURE_GAP` between them
 * and around them; a single block fills its image.
 *
 * `embedFonts` includes the app's self-hosted fonts in the captured image.
 * The function imports snapDOM on demand to keep it out of the entry bundle.
 *
 * The click that starts the capture owns it. The capture can finish after
 * inspect mode exits and its block boundaries unmount, so this function takes
 * no `AbortSignal`.
 */
export async function captureNodesImage(
  elements: readonly HTMLElement[],
  { logoSrc, dpr = window.devicePixelRatio || 1, onDOMRead }: CaptureNodesImageOptions,
): Promise<Blob> {
  const outer = elements.filter(
    (element) => !elements.some((other) => other !== element && other.contains(element)),
  );
  const first = outer[0];
  if (first === undefined) {
    throw new Error('There is no block to capture.');
  }
  // Read before the first `await`, while the blocks are still laid out.
  const layout = layoutCaptures(
    outer.map((element) => element.getBoundingClientRect()),
    CAPTURE_GAP,
  );
  const background = resolveCaptureBackground(first);
  // snapDOM reads the live blocks until it has built each snapshot, including
  // for the image size. The canvases are drawn from the snapshots alone.
  let snapshots: CaptureResult[];
  try {
    const { snapdom } = await import('@zumer/snapdom');
    snapshots = await Promise.all(
      outer.map((element) =>
        snapdom(element, {
          dpr,
          backgroundColor: resolveCaptureBackground(element),
          embedFonts: true,
          exclude: [`[${CAPTURE_EXCLUDE_ATTRIBUTE}]`],
          excludeMode: 'remove',
        }),
      ),
    );
  } finally {
    onDOMRead?.();
  }
  // Canvas output lets the captures and banner share one device-pixel scale.
  const captures = await Promise.all(snapshots.map((snapshot) => snapshot.toCanvas()));
  const capture =
    captures.length === 1 ? captures[0]! : composeCaptures(captures, layout, dpr, background);
  return await toPngBlob(
    logoSrc === null ? capture : await appendScreenshotBanner(capture, { dpr, logoSrc }),
  );
}

/** Composes the captured canvases at their layout positions, padded by `CAPTURE_GAP`. */
function composeCaptures(
  captures: readonly HTMLCanvasElement[],
  layout: CaptureLayout,
  dpr: number,
  background: string | undefined,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((layout.width + CAPTURE_GAP * 2) * dpr);
  canvas.height = Math.round((layout.height + CAPTURE_GAP * 2) * dpr);
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new Error('The browser could not create a canvas for the screenshot.');
  }
  if (background !== undefined) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  captures.forEach((capture, index) => {
    const position = layout.positions[index]!;
    context.drawImage(
      capture,
      Math.round((position.x + CAPTURE_GAP) * dpr),
      Math.round((position.y + CAPTURE_GAP) * dpr),
    );
  });
  return canvas;
}

/** `HTMLCanvasElement.toBlob` as a promise, rejecting where it yields nothing. */
function toPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) {
        reject(new Error('The browser could not encode the screenshot as a PNG.'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}
