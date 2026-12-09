import { Box, Flex, HStack, Icon, Stack, Text, type BoxProps } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { BANNER_SURFACE_STYLES, type BannerTone } from './banner_surface.ts';

/**
 * A banner styled as `@block/banner`: the fill and border of `tone`, `md`
 * padding, and an `md` icon beside a column of a semibold `md` title above the
 * body. The icon is centered on the title's line. Styles passed in `css` are
 * applied over the banner's surface.
 */
export function Banner({
  tone,
  icon,
  title,
  children,
  css,
  ...rest
}: {
  tone: BannerTone;
  icon: ReactNode;
  title: ReactNode;
  children: ReactNode;
} & Omit<BoxProps, 'title' | 'children'>) {
  return (
    <Box role="note" padding="md" css={[BANNER_SURFACE_STYLES[tone], css]} {...rest}>
      <HStack gap="sm" alignItems="start">
        {/* `1lh` is one line of `md` text, the title's line height. */}
        <Flex textStyle="md" height="1lh" alignItems="center" flexShrink={0}>
          <Icon size="md">{icon}</Icon>
        </Flex>
        <Stack gap="xs" flex="1" minW="0">
          <Text textStyle="md" fontWeight="semibold">
            {title}
          </Text>
          {children}
        </Stack>
      </HStack>
    </Box>
  );
}
