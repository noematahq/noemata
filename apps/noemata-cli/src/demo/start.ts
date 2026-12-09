import path from 'node:path';
import * as clack from '@clack/prompts';
import { type Logger, SILENT_LOGGER } from '@noemata/telemetry/logger';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { DEMO_PROFILE_NAMES, DEMO_PROFILES, type DemoProfileName } from '@noemata/demo/profiles.ts';
import {
  PROJECT_APP_TLS_VALUES,
  type ProjectAppTLS,
} from '@noemata/project-config/app/app_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { isProjectAppTLS } from '../init/configure.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { deriveDeploymentName } from '../project/deployment/deployment_name.ts';
import {
  assertDeploymentReady,
  reportDeploymentReadiness,
} from '../project/deployment/report_initialization.ts';
import { runClickHouseCompatibilityStep } from '../init/steps/db/clickhouse_compatibility_step.ts';
import { getProject, getProjectAt, updateProject } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { isPortAvailable } from '../services/process/check_ports.ts';
import { resolveDevMode } from '../services/noemata/resolve_launch_mode.ts';
import { isServiceUnsupportedError } from '../services/service_start.ts';
import { SHIFT_PORTS_FLAG_OPTION } from '../services/process/port_shift.ts';
import { runServices } from '../up/run_services.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { introWelcome } from '../util/intro_welcome.ts';
import { type Phase, runPhase } from '../terminal/phase.ts';
import {
  applyPlatform,
  applyShop,
  waitForClickHousePing,
  waitForTelemetryTables,
} from './apply.ts';
import {
  type ClusterState,
  clusterState,
  PLATFORM_NAMESPACE,
  SHOP_NAMESPACE,
  createCluster,
  demoClusterName,
  k3dPublishedPorts,
  startCluster,
  writeKubeconfig,
} from './cluster.ts';
import { describeNamespaceProgress, namespaceProgress } from './cluster_progress.ts';
import {
  DemoClickHouseLocationError,
  DemoCommandError,
  InsufficientDockerMemoryError,
} from './demo_errors.ts';
import {
  type DemoClickHouseEndpoint,
  type RemoteClickHouse,
  inClusterEndpoint,
  queryDemoClickHouse,
  remoteClickHouseOf,
  spanCopyViewStatements,
} from './demo_clickhouse.ts';
import { setUpRemoteClickHouse } from './remote_setup.ts';
import { demoKubeconfigFile, demoStartLogFile, toDemoProject } from './demo_project.ts';
import { type DockerMemory, dockerMemory } from './docker.ts';
import { DemoKubectl } from './kubectl.ts';
import { type DemoDeploySummaryInput, demoDeploySummary } from './deploy_summary.ts';
import { demoPackagePaths } from './package_dir.ts';
import { type DemoPorts, findFreeDemoPorts } from './ports.ts';
import type { AgentIntegrationChoice } from './agent_integrations.ts';
import { demoDeploymentName, ensureDemoProject } from './project.ts';
import { startToolLog } from './tool_output.ts';
import { ensureDemoTools } from './tools.ts';

const DEFAULT_PROFILE: DemoProfileName = 'standard';
const DEFAULT_PROJECT_DIR = './noemata-demo';

export async function runDemoStart(): Promise<void> {
  await runCLICommand(
    async ({ args, logger: diagnosticLogger, signal }) => {
      const verbose = args.values.verbose || args.values.debug || args.values.trace;
      const logger = verbose ? diagnosticLogger : SILENT_LOGGER;
      const interactive = process.stdin.isTTY ?? false;
      const yes = args.values.yes === true;
      const dev = resolveDevMode(args.values.dev === true, args.values.prod === true);
      const open = (args.values.open as boolean | undefined) ?? interactive;

      try {
        const { dir, existing } = await resolveProjectDir(args.values.project, {
          interactive,
          yes,
        });
        const recorded = existing === null ? null : await toDemoProject(existing);
        const deploymentName =
          existing?.config.deployment === undefined
            ? demoDeploymentName()
            : deriveDeploymentName(existing.config, existing.worktreeName);
        const clusterName = demoClusterName(deploymentName);

        // The Docker reads need neither k3d nor kubectl, so they run while a
        // first start downloads both.
        const [tools, memory, publishedPorts] = await Promise.all([
          ensureDemoTools(),
          dockerMemory(),
          k3dPublishedPorts(),
        ]);
        const state = await clusterState(tools.k3d, clusterName);
        if (state !== 'absent' && recorded === null) {
          clack.log.error(
            `The ${clusterName} cluster exists, but ${dir} has no demo config in .data/demo/, so the cluster's ports and profile are unknown. ` +
              `Delete the cluster with \`k3d cluster delete ${clusterName}\`, then run \`noemata demo start\` again.`,
          );
          throw new GracefulExitError(1);
        }
        const profile = resolveProfile(args.values.profile, recorded?.profile ?? null, state);
        const clickhouseURL = args.values['clickhouse-url'] as string | undefined;
        const recordedRemote = recorded === null ? null : recorded.ports.clickhouse === null;
        assertClickHouseLocation(clickhouseURL, recordedRemote, existing);
        const inClusterClickHouse =
          recordedRemote === null ? clickhouseURL === undefined : !recordedRemote;
        if (state !== 'running') {
          assertDockerMemory(memory, profile);
        }
        const ports =
          recorded !== null && state !== 'absent'
            ? recorded.ports
            : await choosePorts(recorded?.ports ?? null, inClusterClickHouse, publishedPorts);
        // A new remote ClickHouse is set up before the cluster exists, so a
        // rejected account leaves nothing behind.
        const remoteSetup =
          clickhouseURL !== undefined && recordedRemote !== true
            ? await setUpRemoteClickHouse(clickhouseURL, {
                dir,
                interactive: interactive && !yes,
                signal,
              })
            : null;
        if (state === 'absent' && interactive && !yes) {
          await confirmDeploy({
            clusterName,
            profile,
            ports,
            projectDir: dir,
            remoteClickHouse: remoteSetup?.remote.hosts ?? remoteHosts(existing),
          });
        }
        if (recordedRemote === true && existing !== null) {
          await recordCompatibility(existing, interactive && !yes);
        }

        // The project records the deployment name, profile, and ports before
        // the cluster exists, so a failed first start resumes the same cluster.
        const agents = resolveAgentChoice(args.values.agents as boolean | undefined, {
          interactive,
          yes,
        });
        const pkg = demoPackagePaths();
        const project = await ensureDemoProject({
          dir,
          ports,
          remote: remoteSetup?.remote ?? null,
          env: remoteSetup?.env ?? null,
          deploymentName,
          demo: {
            profile,
            shop_port: ports.shop,
            clickhouse: inClusterClickHouse ? 'cluster' : 'remote',
          },
          pkg,
          agents,
          tls: resolveDemoTLSFlag(args.values.tls as string | undefined),
          logger,
          signal,
        });

        const live = Boolean(process.stdout.isTTY) && !verbose;
        const logFile = verbose ? null : await startToolLog(demoStartLogFile(project));
        if (state !== 'running') {
          const [verb, done] =
            state === 'absent' ? ['Creating', 'Created'] : ['Starting', 'Started'];
          await runPhase(
            {
              live,
              title: `${verb} the ${clusterName} cluster`,
              done: `${done} the ${clusterName} cluster`,
            },
            () =>
              state === 'absent'
                ? createCluster(tools.k3d, clusterName, ports, logFile)
                : startCluster(tools.k3d, clusterName, logFile),
          );
        }
        const kubeconfig = demoKubeconfigFile(project);
        await writeKubeconfig(tools.k3d, clusterName, kubeconfig);
        const kubectl = new DemoKubectl(tools.kubectl, kubeconfig, logFile);
        const reportPlatform = (phase: Phase) => async () =>
          phase.detail(
            describeNamespaceProgress(await namespaceProgress(kubectl, PLATFORM_NAMESPACE)),
          );

        // The demo's collectors do not create the telemetry tables: the first
        // publication of the project's deployment does. The exporters read
        // the tables' columns when the collectors start, so the deployment is
        // prepared before a collector can start. Noemata needs only ClickHouse
        // and those tables, so it starts without waiting for the shop.
        const clickhousePorts = ports.clickhouse;
        let remote: RemoteClickHouse | null = null;
        let platform: string;
        let endpoint: DemoClickHouseEndpoint;
        if (clickhousePorts === null) {
          // No init container waits for the tables of a remote ClickHouse, so
          // the deployment is prepared before the platform is applied.
          remote = await remoteClickHouseOf(project);
          endpoint = remote.endpoint;
          await prepareDeployment(project, logger);
          platform = await applyPlatform(kubectl, pkg, clusterName, remote.target);
        } else {
          // The platform collector's init container waits for the tables.
          platform = await runPhase(
            {
              live,
              title: 'Waiting for ClickHouse',
              done: `ClickHouse answers on localhost:${clickhousePorts.http}`,
            },
            async (phase) => {
              const applied = await applyPlatform(kubectl, pkg, clusterName, null);
              await waitForClickHousePing(clickhousePorts.http, signal, reportPlatform(phase));
              return applied;
            },
          );
          endpoint = inClusterEndpoint(clickhousePorts.http);
          await prepareDeployment(project, logger);
        }
        await runPhase(
          {
            live,
            title: 'Checking the telemetry tables',
            done: 'The telemetry tables exist',
          },
          (phase) => waitForTelemetryTables(endpoint, signal, reportPlatform(phase)),
        );
        if (remote !== null) {
          // The in-cluster ClickHouse creates this view with a startup script.
          for (const statement of spanCopyViewStatements(platform, remote.target.database)) {
            await queryDemoClickHouse(endpoint, statement, signal);
          }
        }

        await applyShop(kubectl, pkg, profile, clusterName, remote?.target ?? null);
        const shop = await namespaceProgress(kubectl, SHOP_NAMESPACE);
        clack.log.step(
          shop.ready === shop.pods
            ? `The shop is at http://localhost:${ports.shop}.`
            : `The shop is starting at http://localhost:${ports.shop}: ${describeNamespaceProgress(shop)}. ` +
                '`noemata demo status` shows its progress.',
        );

        await runServices(project, {
          detach: args.values.detach === true,
          serviceOutput: verbose ? 'terminal' : 'file',
          dev,
          yes: true,
          open,
          logger,
          signal,
          shiftPorts: args.values['shift-ports'] === true,
          // The demo project's `integrations` config decides both.
          install: { skills: undefined, externalEdits: undefined },
        });
      } catch (error) {
        if (DemoCommandError.is(error) || isServiceUnsupportedError(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      }
    },
    {
      allowNegative: true,
      usage:
        'noemata demo start [--profile <name>] [--clickhouse-url <url>] [--project <path>] [--agents | --no-agents] [--tls <mode>] [--detach] [--dev | --prod] [--open | --no-open] [--shift-ports] [--yes] [--verbose]',
      description:
        'Create or resume the demo cluster, apply the platform and shop, configure the demo project, prepare its deployment once ClickHouse answers, and run Noemata against the cluster once the telemetry tables exist. The shop keeps starting in the background. k3d and kubectl output goes to .data/demo/start.log; --verbose, --debug and --trace print tool and service logs instead.',
      options: {
        verbose: {
          type: 'boolean',
          default: false,
          description: 'Print diagnostic and service logs.',
        },
        profile: {
          type: 'string',
          description: `Shop components to run: ${DEMO_PROFILE_NAMES.join(', ')} (default ${DEFAULT_PROFILE}). The profile is fixed while the cluster exists; run \`noemata demo rm\` before choosing another.`,
        },
        'clickhouse-url': {
          type: 'string',
          description:
            'HTTP(S) URL of a ClickHouse server the demo writes its telemetry to, such as a ClickHouse Cloud service, instead of a ClickHouse in the cluster. Applies to a new demo and is fixed while the demo exists. The demo uses its own database, which `noemata demo rm` drops. In a terminal, the start asks for the ClickHouse account and, for ClickHouse Cloud, an optional API key for server metrics; otherwise it reads NOEMATA_USERNAME, NOEMATA_PASSWORD, CLICKHOUSE_PROMETHEUS_USERNAME, and CLICKHOUSE_PROMETHEUS_PASSWORD from the environment.',
        },
        project: {
          type: 'string',
          short: 'p',
          description: `Demo project directory. Defaults to the demo project that contains the current directory; otherwise asked for (default ${DEFAULT_PROJECT_DIR}).`,
        },
        agents: {
          type: 'boolean',
          description:
            'Install detected coding agent integrations (Claude Code, Codex) in a new project and allow their external file writes. --no-agents installs none. Without either flag, an interactive first start offers detected agents and asks about external writes if any are selected; --yes installs none.',
        },
        tls: {
          type: 'string',
          description: `TLS mode for the Noemata UI: ${PROJECT_APP_TLS_VALUES.join(', ')}. New projects use mkcert when available and self-signed otherwise; existing projects keep their setting unless --tls is passed. \`none\` serves plain HTTP, which limits browsers to six connections.`,
        },
        detach: {
          type: 'boolean',
          short: 'd',
          default: false,
          description: 'Run the Noemata services under detached supervisors instead of attached.',
        },
        dev: {
          type: 'boolean',
          description:
            'Serve the UI from source with hot-reload. Monorepo-only; mutually exclusive with --prod.',
        },
        prod: {
          type: 'boolean',
          description: 'Run the prebuilt server bundle. Mutually exclusive with --dev.',
        },
        open: {
          type: 'boolean',
          description:
            'Open the Noemata UI once it is ready. Defaults to on in a terminal and off otherwise.',
        },
        yes: {
          type: 'boolean',
          short: 'y',
          default: false,
          description: `Deploy without asking, accept the default project directory (${DEFAULT_PROJECT_DIR}), and install no agent integrations.`,
        },
        ...SHIFT_PORTS_FLAG_OPTION,
      },
    },
  );
}

/**
 * Prepares the project's deployment without asking, as `noemata compose up
 * --yes` does. A new deployment gets its storage and generation 0, and the
 * publication of generation 0 creates the telemetry tables. Exits with code 1
 * when the deployment is not ready afterwards.
 */
async function prepareDeployment(project: Project, logger: Logger): Promise<void> {
  assertDeploymentReady(
    await reportDeploymentReadiness(project, logger, { consent: 'yes' }),
    'noemata',
    'noemata demo start',
  );
}

/**
 * Returns the profile for this start. A recorded profile is fixed while its
 * cluster exists; a new cluster uses `--profile`, the recorded profile, or
 * the default.
 */
function resolveProfile(
  flag: string | undefined,
  recorded: DemoProfileName | null,
  state: ClusterState,
): DemoProfileName {
  if (flag !== undefined && !(DEMO_PROFILE_NAMES as readonly string[]).includes(flag)) {
    clack.log.error(
      `Unknown profile "${flag}". Expected one of: ${DEMO_PROFILE_NAMES.join(', ')}.`,
    );
    throw new GracefulExitError(1);
  }
  const requested = flag as DemoProfileName | undefined;
  if (state === 'absent') {
    return requested ?? recorded ?? DEFAULT_PROFILE;
  }
  if (recorded !== null && requested !== undefined && requested !== recorded) {
    clack.log.error(
      `The cluster runs the ${recorded} profile. Run \`noemata demo rm\` before starting it with ${requested}.`,
    );
    throw new GracefulExitError(1);
  }
  return recorded ?? requested ?? DEFAULT_PROFILE;
}

/** Throws when Docker has less free memory than `profile` requires. */
function assertDockerMemory(
  { totalBytes, freeBytes }: DockerMemory,
  profile: DemoProfileName,
): void {
  const required = DEMO_PROFILES.find((p) => p.name === profile)!.required_docker_memory_bytes;
  if (freeBytes < required) {
    throw new InsufficientDockerMemoryError(profile, freeBytes, totalBytes, required);
  }
}

/**
 * Returns the `--project` directory, the containing demo project, or the
 * directory selected for a new project. Also returns any project at that path.
 */
async function resolveProjectDir(
  flag: string | undefined,
  options: { interactive: boolean; yes: boolean },
): Promise<{ dir: string; existing: Project | null }> {
  const current = flag === undefined ? await getProject(process.cwd()) : null;
  if (current !== null && (await toDemoProject(current)) !== null) {
    return { dir: current.dir, existing: current };
  }
  const dir = flag === undefined ? await askProjectDir(options) : path.resolve(flag);
  return { dir, existing: await getProjectAt(dir) };
}

/** The directory of a new demo project: asked in a terminal, else the default. */
async function askProjectDir(options: { interactive: boolean; yes: boolean }): Promise<string> {
  if (options.yes || !options.interactive) {
    return path.resolve(DEFAULT_PROJECT_DIR);
  }
  introWelcome();
  const answer = answerOrExit(
    await clack.text({
      message: 'Where should the demo project live?',
      initialValue: DEFAULT_PROJECT_DIR,
      placeholder: DEFAULT_PROJECT_DIR,
    }),
  );
  return path.resolve(answer.trim() || DEFAULT_PROJECT_DIR);
}

/**
 * Returns ports for a new cluster: `preferred` when they are free, else the
 * first free shift of the base ports. Skips `publishedPorts`, the ports k3d
 * clusters publish, including stopped ones.
 */
async function choosePorts(
  preferred: DemoPorts | null,
  inClusterClickHouse: boolean,
  publishedPorts: ReadonlySet<number>,
): Promise<DemoPorts> {
  const ports = await findFreeDemoPorts(
    preferred,
    inClusterClickHouse,
    publishedPorts,
    isPortAvailable,
  );
  if (ports === null) {
    clack.log.error(
      'No free host ports for the demo cluster near 18123, 19000, and 18080. Free some of those ports, then run `noemata demo start` again.',
    );
    throw new GracefulExitError(1);
  }
  return ports;
}

/** Shows the new cluster summary and exits 0 when the user declines deployment. */
async function confirmDeploy(input: DemoDeploySummaryInput): Promise<void> {
  clack.note(demoDeploySummary(input), 'The demo will run');
  const ok = answerOrExit(await clack.confirm({ message: 'Deploy the demo?', initialValue: true }));
  if (!ok) {
    clack.cancel('Cancelled; nothing was created.');
    throw new GracefulExitError(0);
  }
}

/** Validates `--tls`; returns `undefined` when the flag is absent. */
function resolveDemoTLSFlag(raw: string | undefined): ProjectAppTLS | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isProjectAppTLS(raw)) {
    clack.log.error(
      `Invalid --tls value "${raw}". Expected one of: ${PROJECT_APP_TLS_VALUES.join(', ')}.`,
    );
    throw new GracefulExitError(1);
  }
  return raw;
}

/** Selects detected agent integrations from the flags, or prompts on an interactive first start. */
function resolveAgentChoice(
  flag: boolean | undefined,
  options: { interactive: boolean; yes: boolean },
): AgentIntegrationChoice {
  if (flag === true) {
    return 'all';
  }
  if (flag === false) {
    return 'none';
  }
  return options.interactive && !options.yes ? 'ask' : 'none';
}

/**
 * Throws {@link DemoClickHouseLocationError} when `--clickhouse-url` conflicts
 * with an existing demo: one with an in-cluster ClickHouse, or one with a
 * remote ClickHouse at another address.
 */
function assertClickHouseLocation(
  flag: string | undefined,
  recordedRemote: boolean | null,
  existing: Project | null,
): void {
  if (flag === undefined || recordedRemote === null) {
    return;
  }
  if (!recordedRemote) {
    throw new DemoClickHouseLocationError(
      'This demo runs ClickHouse in its cluster. Run `noemata demo rm` before starting it with --clickhouse-url.',
    );
  }
  const recordedHosts = remoteHosts(existing);
  if (recordedHosts !== null && URL.canParse(flag) && new URL(flag).origin !== recordedHosts) {
    throw new DemoClickHouseLocationError(
      `This demo writes to ClickHouse at ${recordedHosts}. Run \`noemata demo rm\` before starting it with another --clickhouse-url.`,
    );
  }
}

/** Returns the external ClickHouse origin recorded in `project`, or `null` when absent. */
function remoteHosts(project: Project | null): string | null {
  const clickhouse = project?.config.db?.clickhouse;
  const hosts =
    clickhouse !== undefined && 'external' in clickhouse ? clickhouse.external.hosts : undefined;
  return hosts === undefined ? null : new URL(hosts).origin;
}

/** Updates the recorded ClickHouse release of a resumed demo with a remote ClickHouse. */
async function recordCompatibility(project: Project, interactive: boolean): Promise<void> {
  const config = await runClickHouseCompatibilityStep(project.config, {
    envFile: getProjectPaths(project).envFile,
    pendingEnv: null,
    portOffset: getWorktreePortOffset(project.worktreeName),
    interactive,
  });
  if (config !== project.config) {
    await updateProject({ ...project, config });
  }
}
