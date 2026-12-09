import { whichBinary } from '@noemata/std/server/which.ts';
import { ClaudeExecutableNotFoundError } from './claude_code_errors.ts';

/** Name of the Claude Code CLI on `PATH`. */
const CLAUDE_BINARY = 'claude';

/** Memoized `PATH` lookup. Cleared after failure so later calls can retry. */
let lookup: Promise<string> | undefined;

/**
 * Resolves the configured executable path or finds Claude Code on `PATH`.
 *
 * @throws {ClaudeExecutableNotFoundError} when no executable is found.
 */
export function resolveClaudeExecutable(configuredPath: string | undefined): Promise<string> {
  if (configuredPath !== undefined) {
    return Promise.resolve(configuredPath);
  }
  lookup ??= whichBinary(CLAUDE_BINARY)
    .then((found) => {
      if (found === null) {
        throw new ClaudeExecutableNotFoundError(CLAUDE_BINARY);
      }
      return found;
    })
    .catch((error: unknown) => {
      lookup = undefined;
      throw error;
    });
  return lookup;
}
