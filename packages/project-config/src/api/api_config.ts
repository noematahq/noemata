import {
  authenticationConfigSchema,
  type AuthenticationConfig,
} from '@noemata/app-config/config/api/authentication_config.ts';
import {
  sessionStorageConfigSchema,
  type SessionConfig,
} from '@noemata/app-config/config/api/session_config.ts';
import { DURATION_PATTERN } from '@noemata/std/duration.ts';
import { ts } from '@noemata/tinyschema';

/** API policy; listener port and TLS are configured through app.local. */
export interface ProjectAPIConfig {
  /** Login policy; defaults to none, independently of stored credentials. */
  authentication?: AuthenticationConfig;
  /** Omitted session fields retain the application defaults. */
  session?: Partial<SessionConfig>;
}

export const projectAPIConfigSchema = ts.exact<ProjectAPIConfig>()(
  ts.def(
    'ProjectAPIConfig',
    ts.object(
      {
        authentication: authenticationConfigSchema,
        session: ts.object(
          {
            storage: sessionStorageConfigSchema,
            lifetime: ts.string({ pattern: DURATION_PATTERN }),
          },
          { additionalProperties: false },
        ),
      },
      { additionalProperties: false },
    ),
  ),
);
