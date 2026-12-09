import { claudeDesktopResumeURL } from '@noemata/specs/model/agent/agent_capability.ts';
import type { AgentCapabilityControlsProps } from '../agent_browser_driver.ts';
import { OpenInDesktopButton } from './open_in_desktop_button.tsx';

/** Renders the Claude Desktop hand-off when the server offers it. */
export function CapabilityControls({
  capabilities,
  sessionId,
  sessionStored,
  sessionStatus,
  streaming,
  placement,
}: AgentCapabilityControlsProps) {
  if (!capabilities.includes('open_in_desktop') || sessionId === undefined) {
    return null;
  }
  // Only a stored session can open elsewhere; a pending turn or another holder would race the hand-off.
  const blocked =
    streaming ||
    sessionStatus === 'running' ||
    sessionStatus === 'queued' ||
    sessionStatus === 'external';
  return (
    <OpenInDesktopButton
      placement={placement}
      disabled={!sessionStored || blocked}
      // The browser hands the link to the operating system; the page stays.
      onClick={() => window.location.assign(claudeDesktopResumeURL(sessionId))}
    />
  );
}
