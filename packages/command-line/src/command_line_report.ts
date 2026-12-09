import type { CommandTypes } from '@noemata/commands/command_request.ts';

/** What the command line prints and returns after a command finishes. */
export interface CommandLineReport {
  /** The line printed after the command's output, e.g. `Found 3 workflows.` */
  summary: string;
  /** The process exit code: `0`, or `1` when the result records a failure such as a row error. */
  exitCode: number;
}

/** Computes the {@link CommandLineReport} of one run from its arguments and result. */
export type CommandLineReporter<O, R> = (run: { args: O; result: R }) => CommandLineReport;

/** The keys of the commands in `C` that return a JSON result. */
type JSONCommandKey<C extends CommandTypes> = {
  [K in keyof C & string]: 'json' extends keyof C[K]['results'] ? K : never;
}[keyof C & string];

/**
 * A reporter for each command of a registry with the command types `C` that
 * returns a JSON result, keyed by command key. The command line runs the
 * `json` format.
 */
export type CommandLineReporters<C extends CommandTypes> = {
  [K in JSONCommandKey<C>]: CommandLineReporter<C[K]['options'], C[K]['results']['json']>;
};
