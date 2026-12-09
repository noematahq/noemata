import type { CommandContext, CommandFactory } from '@noemata/commands/command.ts';
import type {
  AnyEnabledSpec,
  EnabledOptions,
  EnabledResult,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import type { FrameWorkspace } from '../store/open_layered_frame_store.ts';
import { workspaceCommand } from './workspace_command.ts';

/** Builds the enable or disable command of `spec` over the workspace that `workspace` opens. */
export function enabledCommand<H>(
  spec: AnyEnabledSpec,
  workspace: (context: CommandContext<EnabledOptions, never, H>) => Promise<FrameWorkspace>,
): CommandFactory<EnabledOptions, { json: EnabledResult }, never, H> {
  return workspaceCommand(async () => {
    const { setEnabled } = await import('./enabled_commands.ts');
    return (store, directory, context) => setEnabled(store, directory, spec, context);
  }, workspace);
}
