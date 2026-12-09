import type { CommandContext, CommandFactory } from '@noemata/commands/command.ts';
import type {
  ConnectorCreateOptions,
  CreateResult,
  ResourceCreateOptions,
  SecretCreateOptions,
  SecretCreateResult,
  WorkflowCreateOptions,
} from '@noemata/frames-schema/commands/create_specs.ts';
import type { FrameWorkspace } from '../store/open_layered_frame_store.ts';
import { workspaceCommand } from './workspace_command.ts';

type Workspace<O, H> = (context: CommandContext<O, never, H>) => Promise<FrameWorkspace>;

const implementation = () => import('./create_commands.ts');

/** Builds `workflow/create` over the workspace that `workspace` opens. */
export function createWorkflowCommand<H>(
  workspace: Workspace<WorkflowCreateOptions, H>,
): CommandFactory<WorkflowCreateOptions, { json: CreateResult }, never, H> {
  return workspaceCommand(() => implementation().then((m) => m.createWorkflow), workspace);
}

/** Builds `resource/create` over the workspace that `workspace` opens. */
export function createResourceCommand<H>(
  workspace: Workspace<ResourceCreateOptions, H>,
): CommandFactory<ResourceCreateOptions, { json: CreateResult }, never, H> {
  return workspaceCommand(() => implementation().then((m) => m.createResource), workspace);
}

/** Builds `connector/create` over the workspace that `workspace` opens. */
export function createConnectorCommand<H>(
  workspace: Workspace<ConnectorCreateOptions, H>,
): CommandFactory<ConnectorCreateOptions, { json: CreateResult }, never, H> {
  return workspaceCommand(() => implementation().then((m) => m.createConnector), workspace);
}

/** Builds `secret/create` over the workspace that `workspace` opens. */
export function createSecretCommand<H>(
  workspace: Workspace<SecretCreateOptions, H>,
): CommandFactory<SecretCreateOptions, { json: SecretCreateResult }, never, H> {
  return workspaceCommand(() => implementation().then((m) => m.createSecret), workspace);
}
