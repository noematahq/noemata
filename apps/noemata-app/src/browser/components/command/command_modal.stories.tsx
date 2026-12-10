import { useEffect, useState } from 'react';
import { map, switchMap, timer } from 'rxjs';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { Box, Text } from '@chakra-ui/react';
import { LuHouse, LuSettings, LuSun, LuMoon, LuFile } from 'react-icons/lu';
import { CommandProvider } from './command_provider.tsx';
import { useCommandContext } from './use_command_context.ts';
import type { Command, CommandAction, CommandSearchProvider } from './command_types.ts';

/** Returns each link command's href; these stories render outside the app router. */
function commandHref(command: Command): string | undefined {
  return command.href;
}

const sampleCommands: CommandAction[] = [
  {
    id: 'navigate:home',
    label: 'Go to Home',
    icon: <LuHouse />,
    shortcut: { key: 'h', meta: true, shift: true },
    execute: () => {},
  },
  {
    id: 'navigate:settings',
    label: 'Go to Settings',
    icon: <LuSettings />,
    execute: () => {},
  },
  {
    id: 'theme:light',
    label: 'Switch to Light Mode',
    icon: <LuSun />,
    execute: () => {},
  },
  {
    id: 'theme:dark',
    label: 'Switch to Dark Mode',
    icon: <LuMoon />,
    execute: () => {},
  },
];

const fileSearchProvider: CommandSearchProvider = (query$) =>
  query$.pipe(
    // `timer` models a 100ms async fetch; `switchMap` cancels the prior one when
    // the query changes.
    switchMap((query) =>
      timer(100).pipe(
        map(() => {
          const files = [
            'README.md',
            'package.json',
            'tsconfig.json',
            'src/index.ts',
            'src/app.tsx',
            'src/components/button.tsx',
            'src/components/modal.tsx',
            'src/utils/helpers.ts',
          ];
          const commands = files
            .filter((f) => f.toLowerCase().includes(query.toLowerCase()))
            .map((f): Command => ({
              id: `file:${f}`,
              label: f,
              icon: <LuFile />,
              execute: () => {},
            }));
          return { commands };
        }),
      ),
    ),
  );

const meta = preview.meta({
  title: 'Chrome/Command/Modal',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <CommandProvider commandHref={commandHref}>
        <Box padding="xl">
          <Story />
        </Box>
      </CommandProvider>
    ),
  ],
});

function InteractiveDemoContent() {
  const { registerCommand, registerSearchProvider } = useCommandContext();
  const [lastCommand, setLastCommand] = useState<string | null>(null);

  useEffect(() => {
    const unregisters = [
      ...sampleCommands.map((cmd) =>
        registerCommand({ ...cmd, execute: () => setLastCommand(cmd.label) }),
      ),
      registerSearchProvider(fileSearchProvider),
    ];
    return () => {
      for (const unregister of unregisters) {
        unregister();
      }
    };
  }, [registerCommand, registerSearchProvider]);

  return (
    <>
      <Text color="fg.muted" marginBottom="lg">
        Press <strong>⌘K</strong> to open the command palette. Use ↑/↓ to navigate, Enter to select.
      </Text>
      {lastCommand && (
        <Text fontWeight="medium">
          Last executed: <strong>{lastCommand}</strong>
        </Text>
      )}
    </>
  );
}

export const InteractiveModal = meta.story({
  name: 'Interactive (press ⌘K)',
  render: () => <InteractiveDemoContent />,
});
