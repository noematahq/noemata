import { ts, type Schema } from '@noemata/tinyschema';
import type { Expressible } from '../blocks/nodes/expressible.ts';
import { expressionSchema, type Expression } from '../blocks/nodes/expressions/index.ts';

/**
 * Command options are authored as literals or expressions. Optional options
 * remain optional, and each expression resolves to that option's value. The
 * separate `progress` field names a writable binding, such as
 * `@expr/context_state`, that receives the run's progress table. The field is
 * omitted from command arguments, and command specs cannot define an option
 * named `progress`.
 */
export type CommandArguments<O> = 'progress' extends keyof O
  ? never
  : { [K in keyof O]: Expressible<Exclude<O[K], undefined>> } & { progress?: Expression };

/** Schema for the `progress` field in {@link CommandArguments}. */
export const COMMAND_PROGRESS_FIELD: { progress: Schema<Expression> } = {
  progress: ts.lazy(() => expressionSchema),
};
