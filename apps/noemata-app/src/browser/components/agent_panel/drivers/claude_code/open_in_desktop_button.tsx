import { Menu } from '@chakra-ui/react';
import { LuAppWindow } from 'react-icons/lu';
import { ComposerButton } from '../../composer_controls.tsx';
import type { AgentCapabilityControlsProps } from '../agent_browser_driver.ts';

export interface OpenInDesktopButtonProps {
  placement: AgentCapabilityControlsProps['placement'];
  /** Whether the hand-off can start now. */
  disabled: boolean;
  onClick(): void;
}

/** A composer control that hands the conversation to Claude Desktop. */
export function OpenInDesktopButton({ placement, disabled, onClick }: OpenInDesktopButtonProps) {
  if (placement === 'menu') {
    return (
      <Menu.Item value="open_in_desktop" disabled={disabled} onSelect={onClick}>
        <LuAppWindow />
        Open in Claude Desktop
      </Menu.Item>
    );
  }
  return (
    <ComposerButton
      disabled={disabled}
      onClick={onClick}
      aria-label="Open in Claude Desktop"
      title="Open this conversation in Claude Desktop"
    >
      <LuAppWindow />
      Desktop
    </ComposerButton>
  );
}
