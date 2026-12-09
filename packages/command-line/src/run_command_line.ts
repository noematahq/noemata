import type { CommandDescriptor } from '@noemata/commands/command.ts';
import { CommandAbortedError, CommandRequestError } from '@noemata/commands/command_errors.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import {
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import { commandKey } from '@noemata/commands/command_name.ts';
import type { CommandRegistry, ResolvedCommand } from '@noemata/commands/command_registry.ts';
import type { CommandTypes } from '@noemata/commands/command_request.ts';
import type { CommandLineReporter, CommandLineReporters } from './command_line_report.ts';
import { commandList } from './command_list.ts';
import { parseCommandArguments } from './parse_command_arguments.ts';
import { resolveCLICommand } from './resolve_cli_command.ts';
import { createStreamCommandIO, type CLIStreams } from './stream_command_io.ts';

/** The lifetime and host dependencies of one command-line run. */
export interface CommandLineRun<H> {
  /** Cancels command execution. */
  signal: AbortSignal;
  /** Passed to the command as `context.host`. */
  host: H;
}

const HELP_FLAGS = new Set(['--help', '-h']);

/**
 * Runs the command named by `args` and returns its process exit code. Prints
 * the command list when no command is given or a leading help request is used.
 * It prints command help for `--help` or `-h` before `--`.
 */
export async function runCommandLine<C extends CommandTypes, H>(
  registry: CommandRegistry<C, H>,
  reporters: CommandLineReporters<C>,
  args: readonly string[],
  streams: CLIStreams,
  run: CommandLineRun<H>,
): Promise<number> {
  run.signal.throwIfAborted();
  const specs = registry.specs();
  const [first] = args;
  if (first === undefined || first === 'help') {
    streams.stdout.write(commandLineUsage(specs));
    return 0;
  }
  const command = resolveCLICommand(specs, args);
  if (command === undefined) {
    if (HELP_FLAGS.has(first)) {
      streams.stdout.write(commandLineUsage(specs));
      return 0;
    }
    streams.stderr.write(`Unknown command: ${first}\n\n${commandLineUsage(specs)}`);
    return 1;
  }
  return runResolvedCommand(registry, reporters, command, streams, run);
}

/**
 * Runs a command that `resolveCLICommand` matched and returns the process exit
 * code. Prints the command's help for `--help` or `-h` before `--`. Otherwise
 * parses the remaining words into the command's options, runs the command,
 * and prints the summary of its report. Returns the report's exit code.
 */
export async function runResolvedCommand<C extends CommandTypes, H>(
  registry: CommandRegistry<C, H>,
  reporters: CommandLineReporters<C>,
  command: ResolvedCommand,
  streams: CLIStreams,
  { signal, host }: CommandLineRun<H>,
): Promise<number> {
  const { spec, rest } = command;
  const separator = rest.indexOf('--');
  const flags = separator === -1 ? rest : rest.slice(0, separator);
  if (flags.some((word) => HELP_FLAGS.has(word))) {
    streams.stdout.write(`${spec.help()}\n`);
    return 0;
  }
  try {
    const key = commandKey(spec.name);
    const args = parseCommandArguments(spec.cli ?? {}, rest);
    const result = await registry.runRequest(
      { [key]: args },
      'json',
      // The command line displays text output and the report; it drops structured events.
      { io: createStreamCommandIO(streams, signal), signal, host, emit: () => {} },
    );
    signal.throwIfAborted();
    // `spec` comes from the registry and returned a JSON result, so `key` names
    // a command with a reporter, and the run validated `args` against its options.
    const reporter = reporters[key as keyof CommandLineReporters<C>] as CommandLineReporter<
      unknown,
      unknown
    >;
    const { summary, exitCode } = reporter({ args, result });
    streams.stdout.write(`${summary}\n`);
    return exitCode;
  } catch (error) {
    if (CommandCancelledError.is(error)) {
      signal.throwIfAborted();
      streams.stderr.write(`${error.message}\n`);
      return 130;
    }
    if (
      CommandRequestError.is(error) ||
      CommandAbortedError.is(error) ||
      CommandInputError.is(error) ||
      CommandFailedError.is(error)
    ) {
      signal.throwIfAborted();
      streams.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

/** The usage text that lists each command with its description. */
export function commandLineUsage(specs: readonly CommandDescriptor[]): string {
  return [
    'Usage: noemata <command>',
    '',
    'Commands:',
    ...commandList(specs),
    '',
    'Run `noemata <command> --help` for the help of a command.',
    '',
  ].join('\n');
}
