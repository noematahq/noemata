import type { ComponentType } from 'react';
import type { AgentSessionStatus } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentCapability } from '@noemata/specs/model/agent/agent_capability.ts';

/** What the panel knows about the open session when it renders a provider's controls. */
export interface AgentCapabilityControlsProps {
  /** The capabilities the server reported for the provider. */
  capabilities: readonly AgentCapability[];
  /** The open session, or undefined before the first prompt. */
  sessionId: string | undefined;
  /** Whether the open session has at least one stored turn. */
  sessionStored: boolean;
  /** The polled status of the open session; undefined when it is idle. */
  sessionStatus: AgentSessionStatus | undefined;
  /** Whether the panel is following a turn. */
  streaming: boolean;
  /**
   * Where the controls render: as buttons in the composer toolbar, or as
   * items of the toolbar's overflow menu when the toolbar is too narrow.
   */
  placement: 'toolbar' | 'menu';
}

/**
 * The browser side of an agent provider. The panel loads it on demand and
 * renders its controls after the model and effort selectors.
 */
export interface AgentBrowserDriver {
  /** Renders a control for each capability the driver knows. */
  CapabilityControls: ComponentType<AgentCapabilityControlsProps>;
}
