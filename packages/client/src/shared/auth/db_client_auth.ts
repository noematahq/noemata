export interface DBClientAuth {
  /** Validates credentials; null uses only the database client's request timeout. */
  validate(signal: AbortSignal | null): Promise<void>;
}
