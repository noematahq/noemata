import type { CLIStreams } from '@noemata/command-line/stream_command_io.ts';
import { registerCommandGroup } from '@noemata/command-line/command_group.ts';
import { resolveCLICommand } from '@noemata/command-line/resolve_cli_command.ts';
import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import {
  CommandRegistry,
  type CommandHostRegistry,
  type CommandTypesOf,
} from '@noemata/commands/command_registry.ts';
import { enabledCommand } from '@noemata/frames/shared/commands/enabled_command.ts';
import {
  CONNECTOR_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  WORKFLOW_ENABLE_SPEC,
  type AnyEnabledSpec,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import {
  CONNECTOR_CREATE_SPEC,
  RESOURCE_CREATE_SPEC,
  SECRET_CREATE_SPEC,
  WORKFLOW_CREATE_SPEC,
} from '@noemata/frames-schema/commands/create_specs.ts';
import {
  createConnectorCommand,
  createResourceCommand,
  createSecretCommand,
  createWorkflowCommand,
} from '@noemata/frames/shared/commands/create_command.ts';
import {
  CONNECTOR_LIST_SPEC,
  RESOURCE_LIST_SPEC,
  SECRET_LIST_SPEC,
  WORKFLOW_LIST_SPEC,
} from '@noemata/frames-schema/commands/list_specs.ts';
import {
  RESOURCE_ANALYZE_SPEC,
  type ResourceAnalyzeOptions,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { FrameWorkspace } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { CommandRunner } from '@noemata/frames/shared/commands/command_runner.ts';
import { createRegistryCommandRunner } from '@noemata/frames/shared/commands/registry_command_runner.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { PREVIEW_PUBLICATION_SPEC, STATUS_SPEC } from '@noemata/specs/commands/publication.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { CLI_PUBLISH_SPEC } from '../publish/cli_publish_spec.ts';
import { takeHostFlags } from './host_flags.ts';
import type { ProjectLocation } from './project_workspace.ts';

/** The dependencies that a CLI command receives as `context.host`. */
export interface CLICommandHost {
  /** The current directory and the project directory selected by `--project`, if any. */
  location: ProjectLocation;
  /** Disposes what a command opens for its run when the run ends. */
  resources: AsyncDisposableStack;
  /** Opens the project's checkout on the first call: its frame store and the working directory the store reads. */
  workspace(): Promise<FrameWorkspace>;
  /** The store of {@link workspace}. */
  frameStore(): Promise<FrameStore>;
  /** The project of the checkout, found on the first call. */
  project(): Promise<Project>;
  logger: Logger;
}

/** A registered command selected by the arguments. */
export interface RegisteredCommand {
  /** The log-level flags, such as `--debug`, for the bootstrap harness to parse. */
  logFlags: string[];
  /** Runs the command and returns the process exit code. */
  run(streams: CLIStreams, signal: AbortSignal, logger: Logger): Promise<number>;
}

const listCommands = () => import('@noemata/frames/shared/commands/list_commands.ts');

/** The enable or disable command of `spec` over the checkout. */
const enabled = (spec: AnyEnabledSpec) =>
  enabledCommand<CLICommandHost>(spec, (context) => context.host.workspace());

/** Opens the checkout for a create command. */
const checkout = (context: { host: CLICommandHost }) => context.host.workspace();

/**
 * The commands that `main.ts` runs through the registry. `connector`,
 * `resource`, and `secret` are not registered as groups: a group command would
 * match their subcommands that the `switch` in `main.ts` runs.
 */
const REGISTRY = registerCommandGroup(
  new CommandRegistry<{}, CLICommandHost>()
    .registerCommand(WORKFLOW_LIST_SPEC, async () => {
      const { listWorkflows } = await listCommands();
      return { json: async (context) => listWorkflows(await context.host.frameStore(), context) };
    })
    .registerCommand(RESOURCE_LIST_SPEC, async () => {
      const { listResources, listResourcesTable } = await listCommands();
      return {
        json: async (context) => listResources(await context.host.frameStore(), context),
        arrow: async (context) => listResourcesTable(await context.host.frameStore(), context),
      };
    })
    .registerCommand(CONNECTOR_LIST_SPEC, async () => {
      const { listConnectors } = await listCommands();
      return {
        json: async (context) => listConnectors(await context.host.frameStore(), context),
      };
    })
    .registerCommand(SECRET_LIST_SPEC, async () => {
      const { listSecrets } =
        await import('@noemata/frames/shared/commands/secret_list_command.ts');
      return { json: async (context) => listSecrets(await context.host.frameStore(), context) };
    })
    .registerCommand(RESOURCE_ANALYZE_SPEC, async () => {
      const [{ analyzeOnCheckout }, { resourceAnalysisTable }] = await Promise.all([
        import('../resource/analyze_command.ts'),
        import('@noemata/frames/shared/commands/resource_analysis_table.ts'),
      ]);
      const json = async (context: CommandContext<ResourceAnalyzeOptions, never, CLICommandHost>) =>
        analyzeOnCheckout(await context.host.project(), context.host, context);
      return {
        json,
        arrow: async (context) => resourceAnalysisTable(await json(context)),
      };
    })
    .registerCommand(STATUS_SPEC, async () => {
      const { draftStatusOfCheckout } = await import('../publish/status_command.ts');
      return {
        json: async (context) =>
          draftStatusOfCheckout(await context.host.project(), context.host.logger, context),
      };
    })
    .registerCommand(CLI_PUBLISH_SPEC, async () => {
      const { publishCheckout } = await import('../publish/command.ts');
      return {
        json: async (context) => publishCheckout(await context.host.project(), context),
      };
    })
    .registerCommand(PREVIEW_PUBLICATION_SPEC, async () => {
      const { previewPublication } = await import('../publish/preview_command.ts');
      return {
        json: async (context) =>
          previewPublication(await context.host.project(), context.host.logger, context),
      };
    })
    .registerCommand(WORKFLOW_ENABLE_SPEC, enabled(WORKFLOW_ENABLE_SPEC))
    .registerCommand(WORKFLOW_DISABLE_SPEC, enabled(WORKFLOW_DISABLE_SPEC))
    .registerCommand(RESOURCE_ENABLE_SPEC, enabled(RESOURCE_ENABLE_SPEC))
    .registerCommand(RESOURCE_DISABLE_SPEC, enabled(RESOURCE_DISABLE_SPEC))
    .registerCommand(CONNECTOR_ENABLE_SPEC, enabled(CONNECTOR_ENABLE_SPEC))
    .registerCommand(CONNECTOR_DISABLE_SPEC, enabled(CONNECTOR_DISABLE_SPEC))
    .registerCommand(WORKFLOW_CREATE_SPEC, createWorkflowCommand(checkout))
    .registerCommand(RESOURCE_CREATE_SPEC, createResourceCommand(checkout))
    .registerCommand(CONNECTOR_CREATE_SPEC, createConnectorCommand(checkout))
    .registerCommand(SECRET_CREATE_SPEC, createSecretCommand(checkout)),
  {
    name: 'workflow',
    title: 'Workflows',
    description: 'List, create, enable, and disable the workflows of the project.',
  },
);

/** The argument and result types of the commands in the CLI registry. */
export type CLICommandTypes = CommandTypesOf<typeof REGISTRY>;

/**
 * The registered commands as `@expr/command` runs them. The CLI has no
 * deployment revisions, so a request whose arguments select one is refused
 * instead of run on files the selector does not name.
 */
const CHECKOUT_REGISTRY: CommandHostRegistry<CLICommandHost> = {
  specs: () => REGISTRY.specs(),
  async runRequest(request, format, context) {
    const [command, args] =
      Object.entries(request as Record<string, Record<string, unknown>>)[0] ?? [];
    if (args?.revision !== undefined) {
      throw new CommandRequestError(
        `The CLI runs "${command}" on the checkout and cannot select a deployment revision; omit \`revision\`.`,
      );
    }
    return REGISTRY.runRequest(request, format, context);
  },
};

/** Returns the runner that `@expr/command` uses in a CLI render, over the registered commands. */
export function createCLICommandRunner(host: CLICommandHost): CommandRunner {
  return createRegistryCommandRunner(CHECKOUT_REGISTRY, () => host);
}

/**
 * Whether the words select the separate `--restore-head` entry point.
 */
function restoresHead(words: readonly string[]): boolean {
  const separator = words.indexOf('--');
  const flags = separator === -1 ? words : words.slice(0, separator);
  return (
    flags[0] === 'publish' &&
    flags.some((word) => word === '--restore-head' || word.startsWith('--restore-head='))
  );
}

/**
 * Returns the registered command named by `args`, or `null` when no command
 * matches or when `publish --restore-head` selects its separate entry point.
 */
export function resolveRegisteredCommand(
  args: readonly string[],
  cwd: string,
): RegisteredCommand | null {
  const flags = takeHostFlags(args);
  const command = resolveCLICommand(REGISTRY.specs(), flags.words);
  if (command === undefined || restoresHead(flags.words)) {
    return null;
  }
  return {
    logFlags: 'error' in flags ? [] : flags.logFlags,
    run: async (streams, signal, logger) => {
      if ('error' in flags) {
        streams.stderr.write(`${flags.error}\n`);
        return 1;
      }
      const [{ runResolvedCommand }, { COMMAND_REPORTS }] = await Promise.all([
        import('@noemata/command-line/run_command_line.ts'),
        import('./command_reports.ts'),
      ]);
      // Disposes the dependencies that the command opened when the run ends.
      await using resources = new AsyncDisposableStack();
      const location = { cwd, projectDir: flags.projectDir };
      const open = async (): Promise<FrameWorkspace> => {
        const { openProjectWorkspace } = await import('./project_workspace.ts');
        const opened = await openProjectWorkspace(location, { logger, resources, signal });
        resources.adopt(opened.store, (store) => store.dispose());
        return opened;
      };
      let workspace: Promise<FrameWorkspace> | null = null;
      let project: Promise<Project> | null = null;
      const host: CLICommandHost = {
        location,
        resources,
        workspace: () => (workspace ??= open()),
        frameStore: async () => (await host.workspace()).store,
        project: async () =>
          (project ??= (await import('./project_workspace.ts')).findProject(location)),
        logger,
      };
      return await runResolvedCommand(REGISTRY, COMMAND_REPORTS, command, streams, {
        signal,
        host,
      });
    },
  };
}
