import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { unlinkProjectFromRegistry } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { unregisterProject } from '../rm/unregister_project.ts';
import { deleteNoemataFiles } from '../rm/command.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { clusterState, deleteCluster } from './cluster.ts';
import { DemoCommandError } from './demo_errors.ts';
import { queryDemoClickHouse, remoteClickHouseOf } from './demo_clickhouse.ts';
import { DEMO_PROJECT_OPTION, findDemoProject } from './demo_project.ts';
import { stopDemoServices } from './stop.ts';
import { ensureDemoTools } from './tools.ts';

export async function runDemoRm(): Promise<void> {
  await runCLICommand(
    async ({ args, signal }) => {
      const force = args.values.force === true;
      const interactive = process.stdin.isTTY ?? false;
      if (!force && !interactive) {
        clack.log.error(
          '`noemata demo rm` needs confirmation. Re-run with --force to delete the cluster and the project without prompting.',
        );
        throw new GracefulExitError(1);
      }
      try {
        const { project, clusterName, ports } = await findDemoProject(args.values.project);
        const dirLabel = path.relative(process.cwd(), project.dir) || '.';
        const remote = ports.clickhouse === null ? await remoteClickHouseOf(project) : null;
        const database =
          remote === null
            ? ''
            : ` the ${remote.target.database} database at ${remote.endpoint.url},`;
        if (!force) {
          const ok = answerOrExit(
            await clack.confirm({
              message: `Delete the ${clusterName} cluster with its data,${database} and Noemata's files in ${dirLabel}?`,
              initialValue: false,
            }),
          );
          if (!ok) {
            clack.cancel('Cancelled.');
            throw new GracefulExitError(0);
          }
        }

        await stopDemoServices(project);
        const tools = await ensureDemoTools();
        if ((await clusterState(tools.k3d, clusterName)) !== 'absent') {
          await deleteCluster(tools.k3d, clusterName);
        }
        clack.log.success(`Deleted the ${clusterName} cluster.`);
        if (remote !== null) {
          await queryDemoClickHouse(
            { ...remote.endpoint, database: 'system' },
            `DROP DATABASE IF EXISTS \`${remote.target.database}\``,
            signal,
          );
          clack.log.success(
            `Dropped the ${remote.target.database} database at ${remote.endpoint.url}.`,
          );
        }

        await unlinkProjectFromRegistry(project.dir, project.dir);
        await unregisterProject(project);
        await deleteNoemataFiles(getProjectPaths(project), { removeSkills: true });
        // `.shared/` contains the deleted deployment's revisions and resource ledger.
        await fsp.rm(path.join(project.dir, '.shared'), { recursive: true, force: true });
        clack.log.success(`Deleted Noemata's files in ${project.dir}.`);
      } catch (error) {
        if (DemoCommandError.is(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      usage: 'noemata demo rm [--project <path>] [--force]',
      description:
        "Stop the demo services, delete the cluster and its data, drop the demo's database on a remote ClickHouse, and remove Noemata-owned files and deployment state from the demo project.",
      options: {
        project: DEMO_PROJECT_OPTION,
        force: {
          type: 'boolean',
          short: 'f',
          default: false,
          description: 'Skip the confirmation.',
        },
      },
    },
  );
}
