import type { Schema } from '@noemata/tinyschema';
import type { CommandIO } from './command_io.ts';
import type { CommandName } from './command_name.ts';
import type { CommandCLIArguments } from './command_cli_arguments.ts';
import type { CommandResults } from './command_results.ts';

/**
 * The name and schemas of a command, without its argument and result types.
 * Use descriptors to store commands with different types in one list.
 */
export interface CommandDescriptor {
  /**
   * The command's name: one `snake_case` word, e.g. `validate`, or a path of
   * words, e.g. `['secret', 'list']`. A registry can hold both `secret` and
   * `['secret', 'list']`.
   */
  name: CommandName;
  /** Menu label, e.g. `Validate frames`. */
  title: string;
  /** One sentence that says what the command does. */
  description: string;
  /**
   * Returns complete help text, including usage, options, and examples.
   * Hosts display this text when the caller asks for command help.
   */
  help(): string;
  /** The schema of the command's arguments, an object keyed by option name. */
  options: Schema;
  /** CLI argument mappings. When omitted, the CLI accepts no command arguments. */
  cli?: CommandCLIArguments;
  /** The schema of the command's JSON result. Omitted when the command returns no JSON result. */
  json?: Schema;
  /** `true` when the command can return its result as an Arrow table. */
  arrow?: true;
  /**
   * The schema of the structured events that the command emits with
   * {@link CommandContext.emit}. Omitted when the command emits none.
   */
  events?: Schema;
}

/**
 * A {@link CommandDescriptor} with the command's name, argument, and result
 * types. `J` is the type of the JSON result, or `never` for a command without
 * one. `A` is `true` for a command that can return an Arrow table. A spec
 * imports no implementation. Modules can list specs without loading the code
 * that runs the commands.
 */
export type CommandSpec<N extends CommandName, O, J, E = never, A extends boolean = false> = Omit<
  CommandDescriptor,
  'name' | 'options' | 'cli' | 'events' | 'json' | 'arrow'
> & {
  name: N;
  options: Schema<O>;
  cli?: CommandCLIArguments<Extract<keyof O, string>>;
  /** Commands with no event type leave `events` unset. */
  events?: [E] extends [never] ? never : Schema<E>;
} & ([J] extends [never] ? { json?: never } : { json: Schema<J> }) &
  (A extends true ? { arrow: A } : { arrow?: never });

/**
 * A {@link CommandSpec} with a JSON result of type `J`. Code that is generic
 * over `J` uses it to read `json` as `Schema<J>`.
 */
export type JSONCommandSpec<
  N extends CommandName,
  O,
  J,
  E = never,
  A extends boolean = false,
> = CommandSpec<N, O, J, E, A> & { json: Schema<J> };

/**
 * The context passed to one command run. {@link H} is the type of the host
 * dependencies available to the command. A registry without host dependencies
 * uses `null`.
 */
export interface CommandContext<O, E = never, H = null> {
  args: O;
  io: CommandIO;
  signal: AbortSignal;
  /** The dependencies supplied by the host for this run. */
  host: H;
  /**
   * Sends a structured event to the host. The CLI drops structured events;
   * use `io` for text output.
   */
  emit(event: E): void;
}

/**
 * Provides one function for each result format in `R`. A run calls only the
 * function for the requested format.
 * Implementations must not read `process` (argv, cwd, stdin) or exit the
 * process. An implementation throws `CommandFailedError` when it could not do
 * its work; findings such as invalid frames belong in the result.
 */
export type CommandImplementation<O, R extends CommandResults, E = never, H = null> = {
  [F in keyof R]-?: (context: CommandContext<O, E, H>) => Promise<R[F]>;
};

/**
 * Loads a command implementation. A registry calls the factory on the
 * command's first run. The host puts the dynamic `import()` of the
 * implementation module in this factory.
 */
export interface CommandFactory<O, R extends CommandResults, E = never, H = null> {
  (): Promise<CommandImplementation<O, R, E, H>>;
}
