/** An agent read process failed to answer a read. */
export class AgentReadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AgentReadError';
  }

  static is(error: unknown): error is AgentReadError {
    return error instanceof AgentReadError;
  }
}
