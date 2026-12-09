import { throwError } from 'rxjs';
import { CommandRunnerUnavailableError } from '../blocks/nodes/expressions/command/command_errors.ts';
import type { CommandRunner } from './command_runner.ts';

/** Fails every run with {@link CommandRunnerUnavailableError}, on hosts that run no commands. */
export const unavailableCommandRunner: CommandRunner = {
  run: (command) => throwError(() => new CommandRunnerUnavailableError(command)),
};
