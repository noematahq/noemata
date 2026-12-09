import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { parseNumberAnswer } from '@noemata/commands/prompt_validation.ts';
import { isDuration } from '@noemata/std/duration.ts';
import { InvalidTimeBoundError } from '@noemata/std/timerange/timerange_errors.ts';
import { TIME_BOUND_STRING_PATTERN } from '@noemata/std/timerange/timerange_types.ts';
import { resolveTimeBound } from '@noemata/std/timerange/timerange_utils.ts';

/** Parses a flag's text value, or throws a {@link CommandRequestError}. */
type FlagValueParser = (flag: string, text: string) => unknown;

type ConvertedFlagKind = 'jsonFlags' | 'numberFlags' | 'dateFlags' | 'durationFlags';

/** The flag kinds whose string value is converted before it becomes the option value. */
export const FLAG_VALUE_PARSERS: readonly (readonly [ConvertedFlagKind, FlagValueParser])[] = [
  ['jsonFlags', parseJSONValue],
  ['numberFlags', parseNumberValue],
  ['dateFlags', parseDateValue],
  ['durationFlags', parseDurationValue],
];

/** The flags of every kind in {@link FLAG_VALUE_PARSERS}, mapped to their option keys. */
export function convertedFlags(definition: CommandCLIArguments): Record<string, string> {
  return Object.fromEntries(
    FLAG_VALUE_PARSERS.flatMap(([kind]) => Object.entries(definition[kind] ?? {})),
  );
}

function parseJSONValue(flag: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CommandRequestError(`${flag} expects JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

function parseNumberValue(flag: string, text: string): number {
  const value = parseNumberAnswer(text);
  if (!Number.isFinite(value)) {
    throw new CommandRequestError(`${flag} expects a number: ${text}`);
  }
  return value;
}

const UNIX_MS = /^\d+$/;

/** Converts Unix milliseconds, an ISO 8601 date, or date math to Unix milliseconds. */
function parseDateValue(flag: string, text: string): number {
  if (UNIX_MS.test(text)) {
    return Number(text);
  }
  const message = `${flag} expects Unix milliseconds, an ISO 8601 date, or date math such as now-1h: ${text}`;
  if (!TIME_BOUND_STRING_PATTERN.test(text)) {
    throw new CommandRequestError(message);
  }
  try {
    return resolveTimeBound(text, Date.now());
  } catch (error) {
    if (InvalidTimeBoundError.is(error)) {
      throw new CommandRequestError(message, { cause: error });
    }
    throw error;
  }
}

function parseDurationValue(flag: string, text: string): string {
  if (!isDuration(text)) {
    throw new CommandRequestError(`${flag} expects a duration such as 30s or 24h: ${text}`);
  }
  return text;
}
