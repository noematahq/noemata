// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toaster } from '../../ui/toaster_instance.ts';
import { copyScreenshotToClipboard } from './copy_screenshot_to_clipboard.ts';

vi.mock('../../ui/toaster_instance.ts', () => ({
  toaster: { create: vi.fn() },
}));

const create = vi.mocked(toaster.create);

function stubClipboard(write: ((items: ClipboardItem[]) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', { value: write && { write }, configurable: true });
}

afterEach(() => {
  create.mockClear();
  stubClipboard(undefined);
});

describe('copyScreenshotToClipboard', () => {
  it('writes the capture as an image/png clipboard item and toasts success', async () => {
    const written: ClipboardItem[][] = [];
    stubClipboard(async (items) => {
      written.push(items);
    });

    copyScreenshotToClipboard(Promise.resolve(new Blob(['png'], { type: 'image/png' })));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(written).toHaveLength(1);
    expect(written[0]![0]!.types).toEqual(['image/png']);
    expect(create).toHaveBeenCalledWith({
      title: 'Screenshot copied to clipboard',
      type: 'success',
    });
  });

  it('hands the write the pending capture rather than awaiting it first', () => {
    // The click's user activation has to still be current when `write` is
    // called, so it must be issued before the capture resolves.
    const write = vi.fn(async () => {});
    stubClipboard(write);

    copyScreenshotToClipboard(new Promise(() => {}));

    expect(write).toHaveBeenCalledTimes(1);
  });

  it('toasts the failure when the capture rejects', async () => {
    stubClipboard(async (items) => {
      await items[0]!.getType('image/png');
    });

    copyScreenshotToClipboard(Promise.reject(new Error('foreignObject blew up')));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(create).toHaveBeenCalledWith({
      title: 'Could not copy the screenshot',
      description: 'foreignObject blew up',
      type: 'error',
    });
  });

  it('toasts the failure when the clipboard write rejects', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });

    copyScreenshotToClipboard(Promise.resolve(new Blob()));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(create).toHaveBeenCalledWith({
      title: 'Could not copy the screenshot',
      description: 'denied',
      type: 'error',
    });
  });

  it('toasts an error instead of throwing when no clipboard exists (insecure context)', async () => {
    stubClipboard(undefined);
    // Rejects, to assert the unconsumed capture is swallowed rather than left
    // to surface as an unhandled rejection.
    const image = Promise.reject(new Error('capture failed'));

    expect(() => copyScreenshotToClipboard(image)).not.toThrow();
    expect(create).toHaveBeenCalledWith({
      title: 'Could not copy the screenshot',
      description: 'The clipboard is unavailable outside a secure (HTTPS) context.',
      type: 'error',
    });
    await expect(image).rejects.toThrow('capture failed');
  });
});
