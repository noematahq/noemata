import type { CommandOutput } from './command_io.ts';

const SILENT_PROGRESS = { update: () => {}, stop: () => {} };

/** A {@link CommandOutput} that discards everything a command writes. */
export const SILENT_COMMAND_OUTPUT: CommandOutput = {
  intro: () => {},
  outro: () => {},
  note: () => {},
  log: () => {},
  progress: () => SILENT_PROGRESS,
};
