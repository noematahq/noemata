import { HStack, Stack, Text } from '@chakra-ui/react';
import { outlineRule } from '../../ui/rule.ts';
import type { AgentCommand } from './agent_commands.ts';

export interface CommandMenuProps {
  /** Commands to list (already filtered to the draft's prefix). */
  commands: readonly AgentCommand[];
  /** Index of the keyboard-highlighted command. */
  activeIndex: number;
  /** Run the command (insert its token into the draft). */
  onSelect(command: AgentCommand): void;
  /** Move the highlight as the pointer hovers a row. */
  onHighlight(index: number): void;
}

/**
 * Floating list of slash commands shown above the composer while the user types
 * a `/command`. Presentational: the composer owns the highlighted index and the
 * keyboard navigation; this renders the rows and reports pointer intent.
 */
export function CommandMenu({ commands, activeIndex, onSelect, onHighlight }: CommandMenuProps) {
  return (
    <Stack
      position="absolute"
      bottom="100%"
      insetX="0"
      marginBottom="xs"
      gap="none"
      bg="bg.panel"
      {...outlineRule('border')}
      animationStyle="overlay-in"
      overflow="hidden"
    >
      {commands.map((command, index) => (
        <HStack
          key={command.name}
          layerStyle="interactive"
          bg={index === activeIndex ? 'bg.muted' : undefined}
          paddingX="md"
          paddingY="sm"
          gap="sm"
          // mousedown (not click) fires before the textarea blurs, so selecting
          // keeps the caret in the composer; preventDefault stops the blur.
          onMouseDown={(event) => {
            event.preventDefault();
            onSelect(command);
          }}
          onMouseEnter={() => onHighlight(index)}
        >
          <Text textStyle="label">/{command.name}</Text>
          <Text fontSize="sm" color="fg.muted" truncate>
            {command.description}
          </Text>
        </HStack>
      ))}
    </Stack>
  );
}
