import path from 'node:path';
import { which } from '@noemata/integration-sdk';
import {
  AGENT_PROVIDERS,
  type AgentProviderId,
} from '@noemata/specs/model/agent/agent_provider.ts';
import type { ProjectAgentsConfig } from '@noemata/project-config/agents/agents_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectLocalConfig } from '@noemata/project-config/local/project_local_config.ts';
import { resolveProjectAgents } from '@noemata/project-config/local/apply_project_local_config.ts';
import { NOEMATA_PROJECT_LOCAL_CONFIG } from '../project/project_files.ts';

/** Returns supported providers whose executable is on PATH. */
export async function detectAgentProviders(
  detectBinary: (binary: string) => Promise<string | undefined> = which,
): Promise<AgentProviderId[]> {
  const detected = await Promise.all(
    AGENT_PROVIDERS.map(async ({ id, executable }) =>
      (await detectBinary(executable)) ? id : null,
    ),
  );
  return detected.filter((id) => id !== null);
}

/**
 * The agents of `project` on this machine: `agents` of `noemata.json` with
 * `noemata.local.json` applied. `undefined` when neither file sets `agents`,
 * which means no answer is recorded for this machine.
 */
export function projectAgents(
  project: Pick<Project, 'dir' | 'config' | 'local'>,
): ProjectAgentsConfig | undefined {
  return resolveProjectAgents(
    project.config.agents,
    project.local.agents,
    path.join(project.dir, NOEMATA_PROJECT_LOCAL_CONFIG),
  );
}

/**
 * The local config that enables the detected providers when neither project
 * file sets `agents`. Returns `project.local` itself otherwise, and when no
 * provider is installed.
 */
export async function detectLocalAgents(
  project: Pick<Project, 'dir' | 'config' | 'local'>,
  detectBinary: (binary: string) => Promise<string | undefined> = which,
): Promise<ProjectLocalConfig> {
  if (projectAgents(project) !== undefined) {
    return project.local;
  }
  const detected = await detectAgentProviders(detectBinary);
  return detected.length === 0
    ? project.local
    : { ...project.local, agents: Object.fromEntries(detected.map((id) => [id, {}])) };
}
