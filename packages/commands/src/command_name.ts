/**
 * A command name: one `snake_case` word such as `validate`, or a path of words
 * such as `['secret', 'list']`.
 */
export type CommandName = string | readonly string[];

type JoinWords<W extends readonly string[]> = W extends readonly [
  infer Head extends string,
  ...infer Tail extends string[],
]
  ? Tail extends []
    ? Head
    : `${Head}/${JoinWords<Tail>}`
  : string;

/** The type of {@link commandKey} for the name `N`, e.g. `'secret/list'`. */
export type CommandKey<N extends CommandName> = N extends readonly string[] ? JoinWords<N> : N;

/** The words of `name`, e.g. `['validate']` or `['secret', 'list']`. */
export function commandWords(name: CommandName): readonly string[] {
  return typeof name === 'string' ? [name] : name;
}

/**
 * The words of `name` joined with `/`, such as `secret/list`. Requests use the
 * key to name the command, and API routes use it as the command path.
 */
export function commandKey<N extends CommandName>(name: N): CommandKey<N>;
export function commandKey(name: CommandName): string {
  return commandWords(name).join('/');
}
