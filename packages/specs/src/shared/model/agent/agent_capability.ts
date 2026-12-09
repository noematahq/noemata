import { ts } from '@noemata/tinyschema';

/**
 * An optional operation that a provider offers in the agent panel.
 * `open_in_desktop` opens the conversation in Claude Desktop from the browser.
 */
export type AgentCapability = 'open_in_desktop';

export const agentCapabilitySchema = ts.exact<AgentCapability>()(
  ts.string({ enum: ts.enum('open_in_desktop') }),
);

/** Returns the deep link that opens a Claude Code session in Claude Desktop. */
export function claudeDesktopResumeURL(sessionId: string): string {
  return `claude://resume?session=${encodeURIComponent(sessionId)}`;
}
