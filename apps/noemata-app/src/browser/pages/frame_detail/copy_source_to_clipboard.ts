import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import { toaster } from '../../ui/toaster_instance.ts';
import { CLIPBOARD_UNAVAILABLE, isClipboardAvailable } from './clipboard_availability.ts';

/**
 * Copies one block's standalone JSON or several blocks as a JSON array.
 * Blocks without authored source are omitted. A toast reports capture warnings
 * or copy errors.
 */
export function copySourceToClipboard(
  captured: ReadonlyArray<CapturedStandaloneBlock | null>,
): void {
  const copied = captured.filter((block) => block !== null);
  const [first] = copied;
  if (first === undefined) {
    toaster.create({
      title: 'Nothing to copy',
      description:
        captured.length === 1
          ? 'This block has no authored source.'
          : 'These blocks have no authored source.',
      type: 'error',
    });
    return;
  }
  if (!isClipboardAvailable()) {
    toaster.create({
      title: 'Could not copy the source',
      description: CLIPBOARD_UNAVAILABLE,
      type: 'error',
    });
    return;
  }
  const missing = captured.length - copied.length;
  const warnings = [
    ...(missing > 0
      ? [
          missing === 1
            ? 'A block has no authored source and was not copied.'
            : `${missing} blocks have no authored source and were not copied.`,
        ]
      : []),
    ...copied.flatMap((block) => block.warnings),
  ];
  const source = captured.length === 1 ? first.block : copied.map((block) => block.block);
  navigator.clipboard.writeText(JSON.stringify(source, null, 2)).then(
    () => {
      toaster.create({
        title: 'Source copied to clipboard',
        ...(warnings.length > 0 && { description: warnings.join('\n') }),
        type: warnings.length > 0 ? 'warning' : 'success',
      });
    },
    (error: unknown) => {
      toaster.create({
        title: 'Could not copy the source',
        ...(error instanceof Error && { description: error.message }),
        type: 'error',
      });
    },
  );
}
