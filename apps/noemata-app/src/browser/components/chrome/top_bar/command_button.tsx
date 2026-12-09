import { Icon, IconButton, Kbd, type IconButtonProps } from '@chakra-ui/react';
import { LuSearch } from 'react-icons/lu';
import { Tooltip } from '../../../ui/tooltip.tsx';
import { useCommandContext } from '../../command/use_command_context.ts';

interface CommandButtonProps extends Omit<IconButtonProps, 'aria-label'> {}

export function CommandButton(props: CommandButtonProps) {
  const { open } = useCommandContext();

  return (
    <Tooltip content="Open command center" openDelay={200} showArrow>
      <IconButton
        onClick={() => open()}
        variant="ghost"
        aria-label="Open command center"
        size={props.size}
        backgroundColor="bg.emphasized"
        _hover={{ backgroundColor: { base: 'gray.300', _dark: 'gray.600' } }}
        paddingLeft="lg"
        paddingRight="lg"
        cursor="text"
        {...props}
      >
        <Icon size="sm">
          <LuSearch />
        </Icon>
        <Kbd backgroundColor="transparent">⌘+K</Kbd>
      </IconButton>
    </Tooltip>
  );
}
