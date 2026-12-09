import { DURATION_PATTERN, type Duration } from '@noemata/std/duration.ts';
import { ts } from '@noemata/tinyschema';

interface SessionStorageConfigDB {
  db: {};
}

interface SessionStorageConfigClient {
  client: {};
}

interface SessionStorageConfigMemory {
  memory: {};
}

type SessionStorageConfig =
  SessionStorageConfigDB | SessionStorageConfigClient | SessionStorageConfigMemory;

export interface SessionConfig {
  storage: SessionStorageConfig;
  /**
   * How long a session lasts after sign-in, as a duration such as `24h` or
   * `30m`. A request does not extend the session. With `storage: db`, the
   * database removes a session from 7 days after sign-in, which ends a
   * session with a longer lifetime early.
   */
  lifetime: Duration;
}

/** The default `session.lifetime`. */
export const DEFAULT_SESSION_LIFETIME: Duration = '24h';

export const sessionStorageConfigSchema = ts.exact<SessionStorageConfig>()(
  ts.oneOf([
    ts.robject({ db: ts.robject({}) }),
    ts.robject({ client: ts.robject({}) }),
    ts.robject({ memory: ts.robject({}) }),
  ]),
);

export const sessionConfigSchema = ts.exact<SessionConfig>()(
  ts.robject({
    storage: sessionStorageConfigSchema,
    lifetime: ts.string({ pattern: DURATION_PATTERN }),
  }),
);
