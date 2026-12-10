import * as clack from '@clack/prompts';
import type { ProjectDBConfig } from '@noemata/project-config/project_config.ts';
import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import { probeSelectableIntegrations } from '../integrations/probe_selectable.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';

/** A coding agent integration detected on this machine. */
export interface DetectedAgentIntegration {
  readonly id: string;
  readonly name: string;
}

/**
 * How `demo start` decides which coding agent integrations the demo project
 * installs: `ask` offers the detected ones in a terminal, `all` installs them
 * unasked (`--agents`), `none` installs none (`--no-agents`, or `--yes`
 * without `--agents`).
 */
export type AgentIntegrationChoice = 'ask' | 'all' | 'none';

/**
 * Returns integrations for supported coding agents detected on this machine for the
 * project in `projectDir`, whose worktree port offset is `portOffset`.
 */
export async function detectAgentIntegrations(
  projectDir: string,
  db: ProjectDBConfig,
  portOffset: number,
): Promise<DetectedAgentIntegration[]> {
  const selectable = await probeSelectableIntegrations(projectDir, db, portOffset);
  return selectable
    .filter((integration) => AGENT_PROVIDERS.some((provider) => provider.id === integration.id))
    .map((integration) => ({ id: integration.id, name: integration.manifest.name }));
}

/**
 * Returns integration IDs selected by `choice`. For `ask`, detected agents
 * are preselected in the prompt. Returns an empty array without prompting
 * when no agents are detected.
 */
export async function chooseAgentIntegrations(
  choice: AgentIntegrationChoice,
  detected: readonly DetectedAgentIntegration[],
): Promise<string[]> {
  if (choice === 'none' || detected.length === 0) {
    return [];
  }
  if (choice === 'all') {
    return detected.map((agent) => agent.id);
  }
  return answerOrExit(
    await clack.multiselect<string>({
      message:
        'Also collect telemetry from the coding agents on this machine? Their sessions land in the demo beside the shop.',
      options: detected.map((agent) => ({ value: agent.id, label: agent.name })),
      initialValues: detected.map((agent) => agent.id),
      required: false,
    }),
  );
}
