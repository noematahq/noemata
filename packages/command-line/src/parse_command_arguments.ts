import { parseArgs } from 'node:util';
import { isParseArgsError } from '@noemata/std/server/parse_args_error.ts';
import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { cliParseOptions } from './cli_parse_options.ts';
import { convertedFlags, FLAG_VALUE_PARSERS } from './flag_value_parsers.ts';
import { parsePairs } from './parse_pairs.ts';

/** Parses flags with Node's parser and maps tokens to command-owned option keys. */
export function parseCommandArguments(
  definition: CommandCLIArguments,
  words: readonly string[],
): Record<string, unknown> {
  const flags = new Map<string, string>(
    Object.entries({
      ...definition.booleanFlags,
      ...definition.negatedFlags,
      ...definition.valueFlags,
      ...definition.listFlags,
      ...definition.pairFlags,
      ...convertedFlags(definition),
    }),
  );
  // Positionals beyond the declared ones collect under `rest` as a list flag's values do.
  const listKeys = new Set([
    ...Object.values(definition.listFlags ?? {}),
    ...(definition.rest === undefined ? [] : [definition.rest]),
  ]);
  const pairKeys = new Set(Object.values(definition.pairFlags ?? {}));
  const parsers = new Map(
    FLAG_VALUE_PARSERS.flatMap(([kind, parse]) =>
      Object.values(definition[kind] ?? {}).map((key) => [key, parse] as const),
    ),
  );
  const negated = new Set(Object.keys(definition.negatedFlags ?? {}));
  try {
    const { tokens } = parseArgs({
      args: [...words],
      options: cliParseOptions(definition),
      allowPositionals: true,
      strict: true,
      tokens: true,
    });
    const options = new Map<string, unknown>();
    const positionals = definition.positionals ?? [];
    let positionalIndex = 0;
    for (const token of tokens) {
      if (token.kind === 'option-terminator') {
        continue;
      }
      const key =
        token.kind === 'option'
          ? flags.get(token.rawName)
          : (positionals[positionalIndex++] ?? definition.rest);
      if (key === undefined) {
        throw new CommandRequestError(`Unexpected argument: ${words[token.index]}`);
      }
      if (listKeys.has(key) && token.value !== undefined) {
        const values = options.get(key);
        options.set(key, [...(Array.isArray(values) ? values : []), token.value]);
        continue;
      }
      if (pairKeys.has(key) && token.kind === 'option' && token.value !== undefined) {
        const pairs = options.get(key);
        options.set(key, {
          ...(typeof pairs === 'object' && pairs !== null ? pairs : {}),
          ...parsePairs([token.value], token.rawName),
        });
        continue;
      }
      if (token.kind === 'option' && negated.has(token.rawName)) {
        options.set(key, false);
        continue;
      }
      const parse = parsers.get(key);
      if (parse !== undefined && token.kind === 'option' && token.value !== undefined) {
        options.set(key, parse(token.rawName, token.value));
        continue;
      }
      options.set(key, token.kind === 'option' ? (token.value ?? true) : token.value);
    }
    return Object.fromEntries(options);
  } catch (error) {
    if (isParseArgsError(error)) {
      throw new CommandRequestError(error.message, { cause: error });
    }
    throw error;
  }
}
