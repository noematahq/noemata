import { Box, Center, Text, type SystemStyleObject } from '@chakra-ui/react';
import { LuCircleX } from 'react-icons/lu';
import { Banner } from '../../../banner/banner.tsx';

/** The block heights up to which the message shows one line, and none. */
const ONE_LINE_MAX_HEIGHT = '8rem';
const NO_MESSAGE_MAX_HEIGHT = '5rem';

/** The scrim's padding, which the container queries subtract from the block height. */
const SCRIM_PADDING = '0.5rem';

const SCRIM_STYLES: SystemStyleObject = {
  containerType: 'size',
  [`@container (max-height: calc(${ONE_LINE_MAX_HEIGHT} - 2 * ${SCRIM_PADDING}))`]: {
    '& [data-error-message]': { WebkitLineClamp: 1 },
  },
  [`@container (max-height: calc(${NO_MESSAGE_MAX_HEIGHT} - 2 * ${SCRIM_PADDING}))`]: {
    '& [data-error-message]': { display: 'none' },
  },
};

/**
 * Shows an error over the stale content when a refetch fails after the block
 * has resolved. A scrim dims the last render, and a centered error banner
 * shows "Update failed". The message is limited to three lines, one in blocks
 * up to 8rem tall, and hidden in blocks up to 5rem tall. The message's
 * tooltip contains the full message.
 *
 * {@link BlockErrorState} replaces the slot when a block fails before it has
 * rendered any content.
 */
export function BlockErrorOverlay({ message }: { message: string }) {
  return (
    <Center
      position="absolute"
      inset="0"
      bg="bg/80"
      padding={SCRIM_PADDING}
      role="alert"
      css={SCRIM_STYLES}
    >
      <Banner
        tone="error"
        icon={<LuCircleX />}
        title={
          <Box as="span" display="block" truncate>
            Update failed
          </Box>
        }
        padding="sm"
        maxW="100%"
        maxH="100%"
        overflow="hidden"
      >
        <Text data-error-message="" title={message} wordBreak="break-word" lineClamp={3}>
          {message}
        </Text>
      </Banner>
    </Center>
  );
}
