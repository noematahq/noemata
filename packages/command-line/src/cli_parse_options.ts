import type { ParseArgsOptionsConfig } from 'node:util';
import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { convertedFlags } from './flag_value_parsers.ts';

/** Adapts command-owned flag spellings to Node's argument parser options. */
export function cliParseOptions(definition: CommandCLIArguments): ParseArgsOptionsConfig {
  const flags = [
    ...Object.keys({ ...definition.booleanFlags, ...definition.negatedFlags }).map((flag) => ({
      flag,
      type: 'boolean' as const,
    })),
    ...Object.keys({ ...definition.valueFlags, ...convertedFlags(definition) }).map((flag) => ({
      flag,
      type: 'string' as const,
    })),
    ...Object.keys({ ...definition.listFlags, ...definition.pairFlags }).map((flag) => ({
      flag,
      type: 'string' as const,
      multiple: true,
    })),
  ];
  return Object.fromEntries(
    flags.map(({ flag, ...option }) => {
      const name = flag.replace(/^-+/, '');
      return [name, { ...option, ...(flag.startsWith('--') ? {} : { short: name }) }];
    }),
  );
}
