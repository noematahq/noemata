import { lazy, type ComponentType } from 'react';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentCapabilityControlsProps } from './agent_browser_driver.ts';

/**
 * Each provider's capability controls, loaded with the provider's browser
 * driver the first time the panel renders them. A provider without browser
 * controls has null, and the panel renders nothing for it.
 */
export const CAPABILITY_CONTROLS: Record<
  AgentProviderId,
  ComponentType<AgentCapabilityControlsProps> | null
> = {
  claude_code: lazy(async () => ({
    default: (await import('./claude_code/claude_code_browser_driver.ts')).claudeCodeBrowserDriver
      .CapabilityControls,
  })),
  codex: null,
  pi: null,
};
