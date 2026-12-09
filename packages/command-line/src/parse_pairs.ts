import { CommandRequestError } from '@noemata/commands/command_errors.ts';

/** Parses repeated `key=value` values of `flag` into a record; a value without `=` or with an empty key is a request error. */
export function parsePairs(inputs: readonly string[], flag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const input of inputs) {
    const separator = input.indexOf('=');
    if (separator <= 0) {
      throw new CommandRequestError(`${flag} must be \`key=value\`, got: ${input}`);
    }
    out[input.slice(0, separator)] = input.slice(separator + 1);
  }
  return out;
}
