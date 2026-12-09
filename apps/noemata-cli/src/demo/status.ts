import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { listRunningServices } from '../services/process/running.ts';
import { clusterState, PLATFORM_NAMESPACE, SHOP_NAMESPACE } from './cluster.ts';
import { describeNamespaceProgress, namespaceProgress } from './cluster_progress.ts';
import { DemoCommandError } from './demo_errors.ts';
import { DEMO_PROJECT_OPTION, findDemoProject } from './demo_project.ts';
import { DemoKubectl } from './kubectl.ts';
import type { DemoPorts } from './ports.ts';
import { ensureDemoTools } from './tools.ts';

export async function runDemoStatus(): Promise<void> {
  await runCLICommand(
    async ({ args }) => {
      try {
        const { project, profile, ports, clusterName, kubeconfig } = await findDemoProject(
          args.values.project,
        );
        clack.intro(`Demo: ${clusterName}`);
        const tools = await ensureDemoTools();
        const cluster = await clusterState(tools.k3d, clusterName);
        clack.log.info(
          `Cluster: ${cluster}, profile ${profile}, ${clickHouseLocation(project, ports)}, shop on http://localhost:${ports.shop}`,
        );
        if (cluster === 'running') {
          const kubectl = new DemoKubectl(tools.kubectl, kubeconfig, null);
          const lines = await Promise.all(
            [PLATFORM_NAMESPACE, SHOP_NAMESPACE].map(
              async (namespace) =>
                `${namespace}: ${describeNamespaceProgress(await namespaceProgress(kubectl, namespace))}`,
            ),
          );
          for (const line of lines) {
            clack.log.info(line);
          }
        }
        const running = await listRunningServices(project);
        clack.log.info(
          `Project: ${project.dir}; ${running.length === 0 ? 'no services running' : `running: ${running.map((s) => s.name).join(', ')}`}`,
        );
        clack.outro('');
      } catch (error) {
        if (DemoCommandError.is(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage: 'noemata demo status [--project <path>]',
      description:
        'Show the demo cluster state, the ready pods and pulling images of the platform and shop namespaces, and running services in the demo project.',
      options: {
        project: DEMO_PROJECT_OPTION,
      },
    },
  );
}

/** Returns the address of the demo's ClickHouse. */
function clickHouseLocation(project: Project, ports: DemoPorts): string {
  if (ports.clickhouse !== null) {
    return `ClickHouse on localhost:${ports.clickhouse.http}`;
  }
  const clickhouse = project.config.db?.clickhouse;
  const hosts =
    clickhouse !== undefined && 'external' in clickhouse ? clickhouse.external.hosts : undefined;
  return `ClickHouse at ${hosts ?? 'an unknown address'}`;
}
