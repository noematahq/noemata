import { chakra, CloseButton, Dialog, Image, Portal } from '@chakra-ui/react';
import { outlineRule } from '../../../ui/rule.ts';

/**
 * Shows `src` as a square thumbnail that opens the image in a dialog. The
 * thumbnail reserves square space while loading and loads near the viewport.
 */
export function SessionImage({
  src,
  name,
  compact = false,
}: {
  src: string;
  /** File name used as the dialog title and alternative text. Empty for unnamed images. */
  name: string;
  /** Uses a small thumbnail that fills its box. The default thumbnail fits the whole image. */
  compact?: boolean;
}) {
  const title = name || 'Image';
  return (
    <Dialog.Root size="cover" placement="center" lazyMount unmountOnExit>
      <Dialog.Trigger asChild>
        <chakra.button
          type="button"
          layerStyle="interactive"
          display="block"
          maxW="full"
          flexShrink={0}
          alignSelf="flex-start"
          aria-label={`Open ${title}`}
        >
          <Image
            src={src}
            alt={title}
            loading="lazy"
            width={compact ? '16' : '64'}
            maxW="full"
            aspectRatio="square"
            objectFit={compact ? 'cover' : 'contain'}
            bg="bg.muted"
            {...outlineRule('border')}
          />
        </chakra.button>
      </Dialog.Trigger>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body display="flex" overflow="auto">
              {/* Auto margins center the image and keep an overflowing image scrollable. */}
              <Image src={src} alt={title} maxW="full" margin="auto" />
            </Dialog.Body>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
