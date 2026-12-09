import { createValidatorFromSchema, ts, type JSONSchemaDocument } from '@noemata/tinyschema';
import type {
  CommandContext,
  CommandDescriptor,
  CommandFactory,
  CommandImplementation,
  CommandSpec,
} from './command.ts';
import {
  CommandAlreadyRegisteredError,
  CommandRequestError,
  InvalidCommandNameError,
} from './command_errors.ts';
import { commandKey, commandWords, type CommandKey, type CommandName } from './command_name.ts';
import { commandRequestSchema, type CommandTypes } from './command_request.ts';
import type { CommandFormat, CommandResults, CommandResultsOf } from './command_results.ts';

/** The context fields that a caller supplies when running a command. */
export type CommandRunContext<H = null> = Omit<CommandContext<unknown, unknown, H>, 'args'>;

/** The part of a {@link CommandRegistry} that a host uses to list and run its commands. */
export interface CommandHostRegistry<H> {
  specs(): CommandDescriptor[];
  runRequest(
    request: unknown,
    format: CommandFormat,
    context: CommandRunContext<H>,
  ): Promise<unknown>;
}

/** The JSON Schema documents for a registry's request and commands. */
export interface CommandRegistryJSONSchema {
  /** The schema of a request to run one of the commands. */
  request: JSONSchemaDocument;
  commands: Record<
    string,
    {
      title: string;
      description: string;
      options: JSONSchemaDocument;
      /** The schema of the command's JSON result, or `null` when it returns none. */
      json: JSONSchemaDocument | null;
      /** Whether the command can return an Arrow table. */
      arrow: boolean;
      /** The schema of the command's structured events, or `null` when it emits none. */
      events: JSONSchemaDocument | null;
    }
  >;
}

interface RegisteredCommand<H> {
  spec: CommandDescriptor;
  /** Validates `args`, loads the implementation, and runs its function for `format`. */
  run(args: unknown, format: CommandFormat, context: CommandRunContext<H>): Promise<unknown>;
}

/** A command matched by the leading words of a command line. */
export interface ResolvedCommand {
  spec: CommandDescriptor;
  /** The words after the command's name, e.g. its flags. */
  rest: string[];
}

const COMMAND_WORD = /^[a-z][a-z0-9_]*$/;

function formatErrors(errors: ReadonlyArray<{ error: string }>): string {
  return errors.map(({ error }) => `  - ${error}`).join('\n');
}

/**
 * The commands available to an entry point, such as the CLI, API server,
 * scheduler, or browser. Each command has a spec and a factory that loads its
 * implementation on its first run. {@link C} records the argument and result
 * types of each registered command. {@link H} is the type of the host
 * dependencies that each run receives as `context.host`.
 */
export class CommandRegistry<C extends CommandTypes = {}, H = null> {
  private readonly commands = new Map<string, RegisteredCommand<H>>();
  /** The result of {@link toJSONSchema}, retained until the registry changes. */
  private jsonSchema: CommandRegistryJSONSchema | undefined;

  /**
   * Registers the command of `spec`. Throws
   * {@link CommandAlreadyRegisteredError} when the registry holds a command
   * with the same name, and {@link InvalidCommandNameError} for a name that is
   * not a `snake_case` word or a path of `snake_case` words.
   */
  registerCommand<N extends CommandName, O, J = never, E = never, A extends boolean = false>(
    spec: CommandSpec<N, O, J, E, A>,
    factory: CommandFactory<O, CommandResultsOf<J, A>, E, H>,
  ): CommandRegistry<
    C & Record<CommandKey<N>, { options: O; results: CommandResultsOf<J, A> }>,
    H
  > {
    const words = commandWords(spec.name);
    if (words.length === 0 || !words.every((word) => COMMAND_WORD.test(word))) {
      throw new InvalidCommandNameError(spec.name);
    }
    const key: string = commandKey(spec.name);
    if (this.commands.has(key)) {
      throw new CommandAlreadyRegisteredError(key);
    }
    let validator: ReturnType<typeof createValidatorFromSchema> | undefined;
    let loading: ReturnType<CommandFactory<O, CommandResultsOf<J, A>, E, H>> | undefined;
    this.commands.set(key, {
      spec,
      run: async (args, format, context) => {
        if (!declaresFormat(spec, format)) {
          throw new CommandRequestError(`"${key}" has no ${format} result`);
        }
        // Compile on the first run so registration does not compile the schema.
        validator ??= createValidatorFromSchema(spec.options);
        const checked = validator.validate(args);
        if (!checked.valid) {
          throw new CommandRequestError(
            `Arguments of "${key}" do not match its options:\n${formatErrors(checked.errors)}`,
          );
        }
        loading ??= factory();
        const implementation = await loading.catch((error: unknown) => {
          // Clear the rejected promise so the next run calls the factory again.
          loading = undefined;
          throw error;
        });
        // The spec declares `format`, so the implementation has its function.
        const run = (implementation as Partial<CommandImplementation<O, CommandResults, E, H>>)[
          format
        ]!;
        // The validator confirmed that `args` matches the options schema.
        return run({ ...context, args: args as O });
      },
    });
    this.jsonSchema = undefined;
    // The returned registry has a type that includes the registered command.
    return this.typed() as CommandRegistry<
      C & Record<CommandKey<N>, { options: O; results: CommandResultsOf<J, A> }>,
      H
    >;
  }

  /**
   * Returns this registry as `CommandRegistry<C, H>`. TypeScript cannot compare
   * the polymorphic `this` with a registry of more command types, but it can
   * compare two registry types.
   */
  private typed(): CommandRegistry<C, H> {
    return this;
  }

  /** The spec for `name`, or `undefined` when no command has that name. */
  get(name: CommandName): CommandDescriptor | undefined {
    return this.commands.get(commandKey(name))?.spec;
  }

  /**
   * Finds the command named by the leading `words`, such as
   * `['secret', 'list']` in `['secret', 'list', '--json']`. When several
   * commands match, this method returns the one with the most words. It returns
   * `undefined` when no registered command matches `words`.
   */
  resolve(words: readonly string[]): ResolvedCommand | undefined {
    for (let length = words.length; length > 0; length--) {
      const command = this.commands.get(commandKey(words.slice(0, length)));
      if (command) {
        return { spec: command.spec, rest: words.slice(length) };
      }
    }
    return undefined;
  }

  /** The specs of the registered commands, in registration order. */
  specs(): CommandDescriptor[] {
    return [...this.commands.values()].map((command) => command.spec);
  }

  /**
   * Returns the JSON Schema of a request and each command's options, JSON
   * result, and event payloads, plus whether each command returns Arrow data.
   * The registry builds the documents on the first call and returns the same
   * object until a command is registered.
   */
  toJSONSchema(): CommandRegistryJSONSchema {
    this.jsonSchema ??= this.buildJSONSchema();
    return this.jsonSchema;
  }

  private buildJSONSchema(): CommandRegistryJSONSchema {
    const specs = this.specs();
    return {
      request: ts.standalone(commandRequestSchema(specs), { $id: 'command_request' }),
      commands: Object.fromEntries(
        specs.map((spec) => {
          const key = commandKey(spec.name);
          // Command words cannot contain periods, so each command has its own `$id`.
          const id = commandWords(spec.name).join('.');
          return [
            key,
            {
              title: spec.title,
              description: spec.description,
              options: ts.standalone(spec.options, { $id: `${id}_options` }),
              json:
                spec.json === undefined ? null : ts.standalone(spec.json, { $id: `${id}_json` }),
              arrow: spec.arrow === true,
              events:
                spec.events === undefined
                  ? null
                  : ts.standalone(spec.events, { $id: `${id}_events` }),
            },
          ];
        }),
      ),
    };
  }

  /**
   * Runs the command named by `name` with `args` and returns its result in
   * `format`. `name` is the command's key, such as `secret/list` for
   * `['secret', 'list']`. Throws {@link CommandRequestError} when the format
   * is undeclared or `args` do not match the command's options.
   */
  async run<N extends keyof C & string, F extends keyof C[N]['results'] & CommandFormat>(
    name: N,
    format: F,
    args: C[N]['options'],
    context: CommandRunContext<H>,
  ): Promise<C[N]['results'][F]> {
    const command = this.commands.get(name);
    if (!command) {
      throw new CommandRequestError(`No command named "${name}" is registered`);
    }
    // The registered implementation returns the result type of `format`.
    return command.run(args, format, context) as Promise<C[N]['results'][F]>;
  }

  /**
   * Runs the command named by `request`. The request is unchecked input, such
   * as an HTTP request body. Returns the result in `format`. Throws
   * {@link CommandRequestError} when the request names no registered command,
   * the command does not return `format`, or its arguments do not match the
   * options.
   */
  async runRequest(
    request: unknown,
    format: CommandFormat,
    context: CommandRunContext<H>,
  ): Promise<unknown> {
    const [entry, ...others] = isPlainObject(request) ? Object.entries(request) : [];
    const command = entry && others.length === 0 ? this.commands.get(entry[0]) : undefined;
    if (!entry || !command) {
      const names = [...this.commands.keys()].join(', ') || 'none';
      throw new CommandRequestError(
        `A command request is an object with one key that names a command. Registered commands: ${names}`,
      );
    }
    return command.run(entry[1], format, context);
  }
}

function declaresFormat(spec: CommandDescriptor, format: CommandFormat): boolean {
  return format === 'json' ? spec.json !== undefined : spec.arrow === true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The argument and result types recorded by a {@link CommandRegistry}. */
export type CommandTypesOf<R> = R extends CommandRegistry<infer C, infer _H> ? C : never;
