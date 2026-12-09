/** The turn process did not exit after the server sent a stop signal. */
export class AgentTurnStillRunningError extends Error {
  constructor(sessionId: string) {
    super(`The turn of session \`${sessionId}\` is still running. Try again after the turn ends.`);
    this.name = 'AgentTurnStillRunningError';
  }

  static is(error: unknown): error is AgentTurnStillRunningError {
    return error instanceof AgentTurnStillRunningError;
  }
}
