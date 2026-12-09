import { preview } from '@noemata/stories/.storybook/preview.ts';
import { HStack, VStack, Text } from '@chakra-ui/react';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { ColorModeProvider } from '../../ui/color_mode/color_mode_provider.tsx';
import { LogoIcon } from './logo_icon.tsx';

const SIZES: Size[] = ['xs', 'sm', 'md', 'lg', 'xl'];

const meta = preview.meta({
  title: 'Logo/LogoIcon',
  component: LogoIcon,
  parameters: { layout: 'centered' },
});

export const Default = meta.story({
  name: 'Default',
  render: () => <LogoIcon />,
});

export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <HStack gap="xl" align="flex-end">
      {SIZES.map((size) => (
        <VStack key={size} gap="sm">
          <LogoIcon size={size} />
          <Text fontSize="xs" color="fg.muted">
            {size}
          </Text>
        </VStack>
      ))}
    </HStack>
  ),
});

export const LightMode = meta.story({
  name: 'Light mode',
  render: () => (
    <ColorModeProvider forcedTheme="light">
      <LogoIcon size="lg" />
    </ColorModeProvider>
  ),
});

export const DarkMode = meta.story({
  name: 'Dark mode',
  render: () => (
    <ColorModeProvider forcedTheme="dark">
      <LogoIcon size="lg" />
    </ColorModeProvider>
  ),
});
