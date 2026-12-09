import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { AGENT_COMMANDS } from './agent_commands.ts';
import { CommandMenu } from './command_menu.tsx';

/** Composer-width frame with headroom so the menu's upward float is visible. */
function ComposerFrame({ children }: { children: ReactNode }) {
  return (
    <Box width="420px" paddingTop="64px" position="relative">
      {children}
    </Box>
  );
}

const meta = preview.meta({
  title: 'Agent/CommandMenu',
  component: CommandMenu,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <ComposerFrame>
        <Story />
      </ComposerFrame>
    ),
  ],
});

export const Default = meta.story({
  render: () => (
    <CommandMenu
      commands={AGENT_COMMANDS}
      activeIndex={0}
      onSelect={() => {}}
      onHighlight={() => {}}
    />
  ),
});
