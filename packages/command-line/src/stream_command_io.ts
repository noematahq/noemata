import type { Readable, Writable } from 'node:stream';
import type { CommandIO, CommandOutput } from '@noemata/commands/command_io.ts';
import { createCommandProgress } from '@noemata/commands/command_progress.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { createTerminalCommandIO } from './terminal_command_io.ts';

/** The output streams of one CLI run. */
export interface CLIStreams {
  stdin: Readable & { isTTY?: boolean };
  stdout: Writable;
  stderr: Writable & { isTTY?: boolean };
}

/**
 * Creates a {@link CommandIO} that writes each intro, outro, and log message
 * on its own line. A note writes its title before its message. A progress
 * update writes its message with `(<current>/<total>)`, or `(<current>)`
 * without a total. Warnings and errors go to `stderr`. Prompts use stderr
 * when both stdin and stderr are TTYs.
 */
export function createStreamCommandIO(streams: CLIStreams, signal: AbortSignal): CommandIO {
  const output: CommandOutput = {
    intro: (title) => void streams.stdout.write(`${title}\n`),
    outro: (message) => void streams.stdout.write(`${message}\n`),
    note: (message, title) => void streams.stdout.write(`${title}\n${message}\n`),
    log: (level, message) => {
      const stream = level === 'warn' || level === 'error' ? streams.stderr : streams.stdout;
      stream.write(`${message}\n`);
    },
    progress: (message, options) => {
      streams.stdout.write(`${message}\n`);
      return createCommandProgress(message, options, {
        update: (current, { message: latest, total }) => {
          const count = total === null ? `${current}` : `${current}/${total}`;
          streams.stdout.write(`${latest} (${count})\n`);
        },
        stop: (closing) => void streams.stdout.write(`${closing}\n`),
      });
    },
  };
  return streams.stdin.isTTY && streams.stderr.isTTY
    ? createTerminalCommandIO(output, { input: streams.stdin, output: streams.stderr }, signal)
    : createNonInteractiveCommandIO(output, signal);
}
