import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { stopAllForProject } from '../services/process/running.ts';
import { stopProjectAgentTurns } from '../services/process/stop_project_agent_turns.ts';
import { clusterState, stopCluster } from './cluster.ts';
import { DemoCommandError } from './demo_errors.ts';
import { DEMO_PROJECT_OPTION, findDemoProject } from './demo_project.ts';
import { ensureDemoTools } from './tools.ts';

/** Stops the demo project's Noemata services and agent turns. */
export async function stopDemoServices(project: Project): Promise<void> {
  await stopAllForProject(project);
  await stopProjectAgentTurns(project.dir);
}

export async function runDemoStop(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      try {
        const { project, clusterName } = await findDemoProject(args.values.project);
        await stopDemoServices(project);
        const tools = await ensureDemoTools();
        if ((await clusterState(tools.k3d, clusterName)) === 'running') {
          await stopCluster(tools.k3d, clusterName);
        }
        clack.log.success(
          `The ${clusterName} cluster is stopped; its data is kept. \`noemata demo start\` resumes it.`,
        );
      } catch (error) {
        if (DemoCommandError.is(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage: 'noemata demo stop [--project <path>]',
      description:
        'Stop the demo project services and pause the cluster while preserving its data for the next `noemata demo start`.',
      options: {
        project: DEMO_PROJECT_OPTION,
      },
    },
  );
}
