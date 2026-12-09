import { PiDriver } from './pi/pi_driver.ts';
import { CodexDriver } from './codex/codex_driver.ts';
import type { AgentDriver } from './agent_driver.ts';
import { ClaudeCodeDriver } from './claude_code/claude_code_driver.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

/** Creates a provider driver inside the short-lived read process. */
export function createAgentDriver(agent: EnabledAgent): AgentDriver {
  switch (agent.provider) {
    case 'pi':
      return new PiDriver(agent);
    case 'codex':
      return new CodexDriver(agent);
    case 'claude_code':
      return new ClaudeCodeDriver(agent);
  }
}
