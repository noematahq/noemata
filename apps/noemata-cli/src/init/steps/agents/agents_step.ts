import * as clack from '@clack/prompts';
import { which } from '@noemata/integration-sdk';
import {
  AGENT_PROVIDERS,
  type AgentProviderId,
} from '@noemata/specs/model/agent/agent_provider.ts';
import type { ProjectAgentsConfig } from '@noemata/project-config/agents/agents_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectLocalConfig } from '@noemata/project-config/local/project_local_config.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { detectAgentProviders, projectAgents } from '../../detect_agents.ts';

/**
 * The providers to preselect: those `agents` enables on this machine, none
 * after a recorded decline, and the detected ones when neither project file
 * sets `agents`.
 */
export function defaultAgentChoices(
  agents: ProjectAgentsConfig | undefined,
  detected: AgentProviderId[],
): AgentProviderId[] {
  if (agents === false) {
    return [];
  }
  if (agents === undefined) {
    return detected;
  }
  return AGENT_PROVIDERS.filter(({ id }) => agents[id]).map(({ id }) => id);
}

/**
 * The local `agents` that enables `choices`. A chosen provider keeps the
 * settings `local` already holds for it; no choice records a decline.
 */
export function applyAgentChoices(
  local: ProjectAgentsConfig | undefined,
  choices: AgentProviderId[],
): ProjectAgentsConfig {
  const settings = local === false ? undefined : local;
  return choices.length === 0
    ? false
    : Object.fromEntries(choices.map((id) => [id, settings?.[id] ?? {}]));
}

/**
 * Offers installed and enabled coding agents for the browser panel and returns
 * the local config that records the answer. Returns `project.local` itself
 * when no provider is installed, which asks nothing.
 */
export async function runAgentsStep(
  project: Pick<Project, 'dir' | 'config' | 'local'>,
  detectBinary: (binary: string) => Promise<string | undefined> = which,
): Promise<ProjectLocalConfig> {
  const detected = await detectAgentProviders(detectBinary);
  if (detected.length === 0) {
    return project.local;
  }
  const preferred = defaultAgentChoices(projectAgents(project), detected);
  const choices = answerOrExit(
    await clack.multiselect<AgentProviderId>({
      message: 'Coding agents for the in-browser panel on this machine (leave empty to disable)?',
      required: false,
      initialValues: preferred,
      options: AGENT_PROVIDERS.filter(
        ({ id }) => detected.includes(id) || preferred.includes(id),
      ).map(({ id, label }) => ({ value: id, label })),
    }),
  );
  return { ...project.local, agents: applyAgentChoices(project.local.agents, choices) };
}
