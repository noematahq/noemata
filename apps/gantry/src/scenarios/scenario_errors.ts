/** Raised when a config names a scenario the registry doesn't define. */
export class UnknownScenarioError extends Error {
  readonly code = 'unknown_scenario';
  readonly unknown: string[];

  constructor(options: { unknown: string[]; known: string[] }) {
    super(
      `Unknown scenario${options.unknown.length === 1 ? '' : 's'}: ${options.unknown.join(', ')}. ` +
        `Known scenarios: ${options.known.join(', ')}.`,
    );
    this.name = 'UnknownScenarioError';
    this.unknown = options.unknown;
  }

  static is(err: unknown): err is UnknownScenarioError {
    return err instanceof UnknownScenarioError;
  }
}
