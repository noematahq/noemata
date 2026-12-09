import type { CommandContext, CommandFactory } from '@noemata/commands/command.ts';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FrameStore } from '../store/frame_store.ts';
import type { FrameWorkspace } from '../store/open_layered_frame_store.ts';

/** A command implementation that reads and writes the files of one workspace. */
export type WorkspaceCommandRun<O, R, H> = (
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  context: CommandContext<O, never, H>,
) => Promise<R>;

/**
 * Loads the implementation on the first run, then runs it with the frame store
 * and working directory that `workspace` opens for each command invocation.
 * The command returns the implementation's result as its JSON result.
 */
export function workspaceCommand<O, R, H>(
  load: () => Promise<WorkspaceCommandRun<O, R, H>>,
  workspace: (context: CommandContext<O, never, H>) => Promise<FrameWorkspace>,
): CommandFactory<O, { json: R }, never, H> {
  return async () => {
    const run = await load();
    return {
      json: async (context) => {
        const { store, directory } = await workspace(context);
        return run(store, directory, context);
      },
    };
  };
}
