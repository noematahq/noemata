import type { CommandIO } from '@noemata/commands/command_io.ts';
import { createProgressEvents } from '@noemata/commands/command_progress.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';

/**
 * Writes the command's output and progress to the event stream. Prompts use their
 * configured non-interactive answers because the stream does not accept input.
 */
export function createEventCommandIO(
  write: (event: CommandEventDTO) => void,
  signal: AbortSignal,
): CommandIO {
  return createNonInteractiveCommandIO(
    {
      intro: (title) => write({ intro: { title } }),
      outro: (message) => write({ outro: { message } }),
      note: (message, title) => write({ note: { title, message } }),
      log: (level, message) => write({ log: { level, message } }),
      progress: createProgressEvents(write),
    },
    signal,
  );
}
