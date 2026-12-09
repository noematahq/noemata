import { ts, type Schema } from '@noemata/tinyschema';
import type { CommandDescriptor } from './command.ts';
import { commandKey } from './command_name.ts';
import type { CommandResults } from './command_results.ts';

/** The argument types and result types per format of each command, keyed by its command key. */
export type CommandTypes = Record<string, { options: unknown; results: CommandResults }>;

/**
 * A request to run one command. The request is an object whose single key is
 * the command's key and whose value holds the arguments, such as
 * `{ validate: {} }` or `{ 'secret/list': {} }`.
 */
export type CommandRequest<C extends CommandTypes> = {
  [N in keyof C & string]: { [K in N]: C[N]['options'] };
}[keyof C & string];

/**
 * The schema for a request to run one of the commands in `specs`. This function
 * needs only the command specs. An authoring schema such as `@expr/command` can
 * include the request schema without a registry.
 */
export function commandRequestSchema(
  specs: readonly CommandDescriptor[],
): Schema<Record<string, unknown>> {
  return ts.taggedUnion(specs.map((spec) => ts.robject({ [commandKey(spec.name)]: spec.options })));
}
