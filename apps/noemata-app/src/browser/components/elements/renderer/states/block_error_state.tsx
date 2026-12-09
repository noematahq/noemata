import { Text, type SystemStyleObject } from '@chakra-ui/react';
import { LuCircleX } from 'react-icons/lu';
import { Banner } from '../../../banner/banner.tsx';

/** Maximum visible message lines. The message's tooltip contains the full message. */
const MESSAGE_LINES = 4;

/** The lines shown when the box's content area is 20rem wide or narrower. */
const NARROW_MESSAGE_LINES = 2;

/**
 * Clamps the message to fewer lines in a narrow box. An inline-size container
 * keeps the box's height from its content.
 */
const NARROW_CLAMP_STYLES: SystemStyleObject = {
  containerType: 'inline-size',
  '@container (max-width: 20rem)': {
    '& [data-error-message]': { WebkitLineClamp: NARROW_MESSAGE_LINES },
  },
};

/**
 * Shows an error in the block slot when the block fails before it has rendered
 * content. This includes reducer errors, queries that fail before returning a
 * result, and React render errors caught by {@link SlotErrorBoundary}.
 *
 * Shows an error `@block/banner` with the block type as its title. The message
 * is limited to four lines, or two when the box's content area is 20rem wide
 * or narrower. The box clips to the slot height, and the message's tooltip
 * contains the full message.
 *
 * {@link BlockErrorOverlay} shows refetch errors over the previous result.
 */
export function BlockErrorState({
  type,
  message,
  onClick,
}: {
  type: string;
  message: string;
  onClick?: () => void;
}) {
  return (
    <Banner
      tone="error"
      icon={<LuCircleX />}
      title={type}
      data-testid="block-error"
      role="alert"
      maxH="100%"
      overflow="hidden"
      css={NARROW_CLAMP_STYLES}
      cursor={onClick ? 'pointer' : undefined}
      onClick={onClick}
    >
      <Text
        data-error-message=""
        title={message}
        whiteSpace="pre-wrap"
        wordBreak="break-word"
        lineClamp={MESSAGE_LINES}
      >
        {message}
      </Text>
    </Banner>
  );
}
