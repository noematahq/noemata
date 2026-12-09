/** Thrown when Claude Code is not configured or cannot be found on `PATH`. */
export class ClaudeExecutableNotFoundError extends Error {
  constructor(binary: string) {
    super(
      `Claude Code executable \`${binary}\` was not found on PATH. Install Claude Code, ` +
        'or set `agents.claude_code.executable_path` to its absolute path.',
    );
    this.name = 'ClaudeExecutableNotFoundError';
  }

  static is(error: unknown): error is ClaudeExecutableNotFoundError {
    return error instanceof ClaudeExecutableNotFoundError;
  }
}
