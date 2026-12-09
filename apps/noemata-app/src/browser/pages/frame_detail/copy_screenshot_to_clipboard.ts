import noop from 'lodash-es/noop.js';
import { toaster } from '../../ui/toaster_instance.ts';
import { CLIPBOARD_UNAVAILABLE, isClipboardAvailable } from './clipboard_availability.ts';

/**
 * The inspect overlay's "copy screenshot" destination: the block's PNG capture
 * goes to the clipboard as an image, ready to paste into a chat, an issue, or
 * a document, and the outcome lands on a toast.
 *
 * The pending capture is handed to `ClipboardItem` rather than awaited: the
 * write must be issued while the click that asked for it is still the current
 * user activation, which rasterizing several frames' worth of DOM would
 * outlive. A failed capture therefore surfaces as a rejected write.
 */
export function copyScreenshotToClipboard(image: Promise<Blob>): void {
  if (!isClipboardAvailable()) {
    // Nothing will consume the capture now — swallow its rejection so a failed
    // one doesn't surface as an unhandled rejection.
    image.catch(noop);
    toaster.create({
      title: 'Could not copy the screenshot',
      description: CLIPBOARD_UNAVAILABLE,
      type: 'error',
    });
    return;
  }
  navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]).then(
    () => {
      toaster.create({ title: 'Screenshot copied to clipboard', type: 'success' });
    },
    (error: unknown) => {
      toaster.create({
        title: 'Could not copy the screenshot',
        ...(error instanceof Error && { description: error.message }),
        type: 'error',
      });
    },
  );
}
