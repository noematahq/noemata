import { Center, Flex, Menu, Portal, Text } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { useCurrentUser } from '../../../hooks/use_current_user.ts';
import { IconButton, type IconButtonProps } from '../../../ui/icon_button.tsx';
import { brandGradientCss } from '../../../ui/brand_gradient.ts';

interface UserButtonProps extends Omit<IconButtonProps, 'aria-label'> {
  /**
   * Renders the username after the avatar, inside the same trigger, so the
   * whole row opens the menu rather than just the avatar circle. Omit for the
   * icon-only avatar.
   */
  showLabel?: boolean;
  /**
   * Width of the centered slot the avatar sits in when `showLabel` is set, so
   * it lines up with the avatar's icon-only position elsewhere (e.g. the rail
   * collapsed). Independent of the visual gap to the label — a wide slot
   * doesn't have to push the label away — see `labelGap`. Ignored without
   * `showLabel`.
   */
  iconSlotWidth?: string;
  /** Gap between the avatar and the label, when `showLabel` is set. */
  labelGap?: string;
}

/**
 * Avatar that opens the user menu; the circle takes the brand gradient while
 * open. With `showLabel`, the username renders beside it as part of the same
 * clickable trigger instead of the avatar alone.
 */
export function UserButton({
  showLabel,
  iconSlotWidth,
  labelGap = 'xs',
  ...props
}: UserButtonProps) {
  const { user } = useCurrentUser();
  const [open, setOpen] = useState(false);

  const { username } = user;
  const initials = useMemo(() => username.substring(0, 1).toUpperCase(), [username]);

  // The circle carries a resting brand fill so it reads as the account
  // affordance; the brand gradient overlays it while the menu is open.
  const gradientCss = open
    ? { backgroundImage: brandGradientCss(0.5), _dark: { backgroundImage: brandGradientCss(0.8) } }
    : undefined;

  const avatarCircle = (
    <Center
      boxSize="8"
      borderRadius="full"
      flexShrink={0}
      backgroundColor="brand.solid"
      color="brand.contrast"
      backgroundRepeat="no-repeat"
      css={gradientCss}
    >
      <Center boxSize="6" fontSize="sm" fontWeight="medium">
        {initials}
      </Center>
    </Center>
  );
  // Centered in a fixed-width slot when `showLabel` places the avatar in an
  // icon column, so it holds the same x-position as its collapsed, icon-only
  // rendering elsewhere in that column.
  const avatar = iconSlotWidth ? (
    <Center width={iconSlotWidth} flexShrink={0}>
      {avatarCircle}
    </Center>
  ) : (
    avatarCircle
  );

  return (
    <Menu.Root
      open={open}
      onOpenChange={(details) => setOpen(details.open)}
      positioning={{ placement: 'bottom-start' }}
    >
      <Menu.Trigger asChild>
        {showLabel ? (
          <Flex asChild alignItems="center" width="full" minW="0" cursor="pointer">
            <button type="button" aria-label="Open user menu">
              {avatar}
              {/* `iconSlotWidth` centers the avatar for alignment, which can
                  leave more room after it than `labelGap` wants; pull the
                  label in with a negative margin instead of widening the
                  slot's own gap, so alignment and visual spacing stay
                  independent. */}
              <Text
                textStyle="label"
                fontSize="sm"
                color="fg.muted"
                truncate
                minW="0"
                marginStart={labelGap}
              >
                {username}
              </Text>
            </button>
          </Flex>
        ) : (
          <IconButton aria-label="Open user menu" size="sm" variant="plain" {...props}>
            {avatar}
          </IconButton>
        )}
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="dropdownMinWidth">
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>{username}</Menu.ItemGroupLabel>
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
