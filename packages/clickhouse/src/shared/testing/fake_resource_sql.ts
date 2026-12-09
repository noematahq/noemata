import type { ResourceSQL } from '../db/resources/resource_sql.ts';
import type { ResourceClock } from '../db/resources/run_resource_steps.ts';

/** A query answer of a {@link fakeResourceSQL}: the rows of every query whose SQL contains `includes`. */
export interface FakeAnswer {
  includes: string;
  rows: (parameters: Record<string, unknown>) => unknown[];
}

/** A {@link ResourceSQL} that records statements and answers queries from a list. */
export interface FakeResourceSQL extends ResourceSQL {
  /** Every command that ran, in order. */
  readonly log: string[];
}

/**
 * A {@link ResourceSQL} whose queries return the rows of the first answer
 * that matches, and whose commands are recorded. `fail` makes a command
 * throw instead. A query no answer matches returns no rows.
 */
export function fakeResourceSQL(
  answers: readonly FakeAnswer[],
  fail: (sql: string) => Error | null = () => null,
): FakeResourceSQL {
  const log: string[] = [];
  return {
    log,
    async query<T>(sql: string, parameters: Record<string, unknown>) {
      const answer = answers.find((candidate) => sql.includes(candidate.includes));
      return (answer?.rows(parameters) ?? []) as T[];
    },
    async command(sql) {
      const error = fail(sql);
      if (error !== null) {
        throw error;
      }
      log.push(sql);
    },
  };
}

/** A clock at `nowMs` whose sleeps advance it instead of waiting, recording each sleep. */
export function fakeClock(nowMs: number): ResourceClock & { sleeps: number[]; current(): number } {
  const sleeps: number[] = [];
  let now = nowMs;
  return {
    sleeps,
    current: () => now,
    now: async () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

/** Creates a fake SQL response with server time in epoch milliseconds. */
export function serverTimeAnswer(now: () => number): FakeAnswer {
  return { includes: 'AS now_ms', rows: () => [{ now_ms: String(now()) }] };
}

/** Creates a fake SQL response that lists `columns` as the columns of every table it is asked about. */
export function tableColumnsAnswer(columns: readonly string[]): FakeAnswer {
  return {
    includes: 'FROM system.columns WHERE qualified IN',
    rows: (parameters) =>
      (parameters.tables as string[]).flatMap((qualified) =>
        columns.map((name) => ({ qualified, name })),
      ),
  };
}
