import type { CommandDescriptor } from '@noemata/commands/command.ts';
import { commandWords } from '@noemata/commands/command_name.ts';

/** One line per command: its words, padded to a common width, and its description. */
export function commandList(specs: readonly CommandDescriptor[]): string[] {
  const names = specs.map((spec) => commandWords(spec.name).join(' '));
  const width = Math.max(...names.map((name) => name.length));
  return specs.map((spec, index) => `  ${names[index]?.padEnd(width)}  ${spec.description}`);
}
