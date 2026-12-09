import { captureNodesImage } from './capture_nodes_image.ts';
import type { InspectChatBlock } from './inspect_mode_context.tsx';
import type { InspectSelectionEntry } from './inspect_selection.ts';

/** The longest edge of a chat screenshot, in device pixels, before it is scaled down. */
const CHAT_SCREENSHOT_MAX_EDGE = 2048;

/**
 * Returns the device pixels per CSS pixel for a chat screenshot of a block of
 * `width` by `height` CSS pixels. The display's `devicePixelRatio` is used
 * unless the longest edge would exceed `CHAT_SCREENSHOT_MAX_EDGE`. The scale
 * is then reduced to fit that edge, down to one device pixel per CSS pixel.
 */
export function chatScreenshotDPR(width: number, height: number, devicePixelRatio: number): number {
  const fitting = CHAT_SCREENSHOT_MAX_EDGE / Math.max(width, height);
  return Math.min(devicePixelRatio, Math.max(1, fitting));
}

/**
 * Captures a selected block in `agent` mode and starts a bannerless screenshot
 * capture at the scale {@link chatScreenshotDPR} returns. Returns `null` when
 * the block has no authored source.
 */
export function toInspectChatBlock(
  capture: InspectSelectionEntry['capture'],
  element: HTMLElement,
): InspectChatBlock | null {
  const captured = capture('agent');
  if (captured === null) {
    return null;
  }
  const { width, height } = element.getBoundingClientRect();
  const dpr = chatScreenshotDPR(width, height, window.devicePixelRatio || 1);
  let screenshot!: Promise<Blob>;
  const domRead = new Promise<void>((resolve) => {
    screenshot = captureNodesImage([element], { logoSrc: null, dpr, onDOMRead: resolve });
  });
  return { captured, screenshot, domRead };
}
