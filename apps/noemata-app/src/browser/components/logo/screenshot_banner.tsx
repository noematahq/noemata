import { HStack, Image, Spacer, Text } from '@chakra-ui/react';
import {
  SCREENSHOT_BANNER,
  SCREENSHOT_BANNER_LOGO,
  SCREENSHOT_BANNER_SITE,
} from '../../../shared/render/screenshot_banner.ts';
import { useColorModeValue } from '../../ui/color_mode/use_color_mode_value.tsx';

/**
 * Attribution strip below a captured frame, rendered by the `/render` route
 * that `noemata screenshot` drives.
 *
 * The asset swaps on color mode rather than a semantic token because the two
 * files differ in artwork, not just in one color — the same reason the login
 * page picks its logo this way.
 */
export function ScreenshotBanner() {
  const logo = useColorModeValue(SCREENSHOT_BANNER_LOGO.light, SCREENSHOT_BANNER_LOGO.dark);
  return (
    <HStack
      flexShrink={0}
      height={`${SCREENSHOT_BANNER.height}px`}
      paddingX="md"
      gap="md"
      bg="bg"
      borderTopWidth="1px"
      borderColor="border.muted"
    >
      <Image src={logo} alt="Noemata" height={`${SCREENSHOT_BANNER.logoHeight}px`} width="auto" />
      <Spacer />
      <Text textStyle="caption">{SCREENSHOT_BANNER_SITE}</Text>
    </HStack>
  );
}
