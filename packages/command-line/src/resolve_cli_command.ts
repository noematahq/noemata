import { parseArgs } from 'node:util';
import type { CommandDescriptor } from '@noemata/commands/command.ts';
import { commandWords } from '@noemata/commands/command_name.ts';
import type { ResolvedCommand } from '@noemata/commands/command_registry.ts';
import { cliParseOptions } from './cli_parse_options.ts';

/** Matches the longest command path while preserving interleaved flags for argument parsing. */
export function resolveCLICommand(
  specs: readonly CommandDescriptor[],
  words: readonly string[],
): ResolvedCommand | undefined {
  const candidates = specs.map((spec) => ({ spec, name: commandWords(spec.name) }));
  candidates.sort((a, b) => b.name.length - a.name.length);
  for (const { spec, name } of candidates) {
    const { tokens } = parseArgs({
      args: [...words],
      options: cliParseOptions(spec.cli ?? {}),
      strict: false,
      allowPositionals: true,
      tokens: true,
    });
    const commandIndexes = new Set<number>();
    let matched = 0;
    for (const token of tokens) {
      if (token.kind === 'option-terminator') {
        break;
      }
      if (token.kind === 'option') {
        continue;
      }
      if (token.value !== name[matched]) {
        break;
      }
      commandIndexes.add(token.index);
      matched++;
      if (matched === name.length) {
        return { spec, rest: words.filter((_, index) => !commandIndexes.has(index)) };
      }
    }
  }
  return undefined;
}
