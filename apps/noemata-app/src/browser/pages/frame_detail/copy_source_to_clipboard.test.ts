// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import { toaster } from '../../ui/toaster_instance.ts';
import { copySourceToClipboard } from './copy_source_to_clipboard.ts';

vi.mock('../../ui/toaster_instance.ts', () => ({
  toaster: { create: vi.fn() },
}));

const create = vi.mocked(toaster.create);

function captured(text: string, warnings: string[] = []): CapturedStandaloneBlock {
  return { block: { '@block/text': text }, warnings, capture: undefined! };
}

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText && { writeText },
    configurable: true,
  });
}

afterEach(() => {
  create.mockClear();
  stubClipboard(undefined);
});

describe('copySourceToClipboard', () => {
  it('writes one block as pretty JSON and toasts success', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);

    copySourceToClipboard([captured('hello')]);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(writeText).toHaveBeenCalledWith(JSON.stringify({ '@block/text': 'hello' }, null, 2));
    expect(create).toHaveBeenCalledWith({ title: 'Source copied to clipboard', type: 'success' });
  });

  it('writes several blocks as an array and reports warnings and blocks without source', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);

    copySourceToClipboard([captured('a', ['first']), null, captured('b', ['second'])]);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify([{ '@block/text': 'a' }, { '@block/text': 'b' }], null, 2),
    );
    expect(create).toHaveBeenCalledWith({
      title: 'Source copied to clipboard',
      description: 'A block has no authored source and was not copied.\nfirst\nsecond',
      type: 'warning',
    });
  });

  it('toasts an error when the clipboard write rejects', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });

    copySourceToClipboard([captured('hello')]);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());

    expect(create).toHaveBeenCalledWith({
      title: 'Could not copy the source',
      description: 'denied',
      type: 'error',
    });
  });

  it('toasts an error instead of throwing when no clipboard exists (insecure context)', () => {
    stubClipboard(undefined);

    expect(() => copySourceToClipboard([captured('hello')])).not.toThrow();
    expect(create).toHaveBeenCalledWith({
      title: 'Could not copy the source',
      description: 'The clipboard is unavailable outside a secure (HTTPS) context.',
      type: 'error',
    });
  });

  it('toasts an error when no selected block has authored source', () => {
    copySourceToClipboard([null]);

    expect(create).toHaveBeenCalledWith({
      title: 'Nothing to copy',
      description: 'This block has no authored source.',
      type: 'error',
    });
  });
});
