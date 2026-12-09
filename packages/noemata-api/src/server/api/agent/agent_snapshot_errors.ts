/** A `git` command for the agent snapshot repository failed. */
export class AgentSnapshotError extends Error {
  constructor(args: readonly string[], detail: string, options?: ErrorOptions) {
    super(
      `\`git ${args.join(' ')}\` failed in the agent's snapshot repository: ${detail}`,
      options,
    );
    this.name = 'AgentSnapshotError';
  }

  static is(error: unknown): error is AgentSnapshotError {
    return error instanceof AgentSnapshotError;
  }
}
