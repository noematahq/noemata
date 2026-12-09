type AgentSessionEffectErrorCode =
  'unavailable' | 'agent' | 'prompt' | 'title' | 'rows' | 'columns' | 'session_id_column';

const messages: Record<AgentSessionEffectErrorCode, string> = {
  unavailable:
    'This host cannot start agent sessions. Run the workflow on a Noemata server that serves the API and the scheduler in one process.',
  agent:
    'The agent is not enabled on this server. Enable it under `agents` in `noemata.local.json` or `noemata.json`; the server must serve an on-disk draft and listen on a loopback address.',
  prompt: 'The prompt must be a non-empty string for every input row.',
  title: 'The title must be a string or NULL for every input row.',
  rows: 'The prompt and title expressions must return one value per input row.',
  columns:
    'The input table has no columns, and a table without columns has no rows. Give the source at least one column, for example `{ "@expr/from_rows": [{ "n": 1 }] }`.',
  session_id_column:
    'The input table already has a `session_id` column. Rename or drop it before this step.',
};

/** Sanitized agent session failure; prompts and titles are never included. */
export class AgentSessionEffectError extends Error {
  readonly code: AgentSessionEffectErrorCode;
  /** The driver the step names, or `null` when the failure does not depend on one. */
  readonly driver: string | null;
  /** The zero-based input row of an invalid prompt or title, or `null`. */
  readonly row: number | null;

  constructor(code: AgentSessionEffectErrorCode, detail: { driver?: string; row?: number } = {}) {
    const driver = detail.driver ?? null;
    const row = detail.row ?? null;
    super(
      `@expr/agent_session: ${messages[code]}` +
        (driver === null ? '' : ` Agent: ${driver}.`) +
        (row === null ? '' : ` Row: ${row}.`),
    );
    this.name = 'AgentSessionEffectError';
    this.code = code;
    this.driver = driver;
    this.row = row;
  }

  static is(error: unknown): error is AgentSessionEffectError {
    return error instanceof AgentSessionEffectError;
  }
}
