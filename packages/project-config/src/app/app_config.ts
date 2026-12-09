import { ts } from '@noemata/tinyschema';
import { localServicePortSchema, type LocalServicePort } from '../local_service_port.ts';

interface ProjectAppConfigExternal {
  external: { hosts: string };
}

const projectAppConfigExternalSchema = ts.exact<ProjectAppConfigExternal>()(
  ts.def(
    'ProjectAppConfigExternal',
    ts.robject(
      {
        external: ts.robject({ hosts: ts.string() }, { additionalProperties: false }),
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * How the local server is served over TLS, chosen in `noemata config`:
 * - `mkcert` — generate a locally-trusted cert (HTTP/2, no browser warning)
 * - `self-signed` — generate an untrusted cert (HTTP/2, browser warning)
 * - `none` — plain HTTP
 *
 * `up` materializes `mkcert`/`self-signed` into a generated cert plus
 * `api.server.tls.file` in `server.yml`.
 */
export type ProjectAppTLS = 'mkcert' | 'self-signed' | 'none';

/** Every valid `app.local.tls` value — single source for the schema and CLI flag validation. */
export const PROJECT_APP_TLS_VALUES = [
  'mkcert',
  'self-signed',
  'none',
] as const satisfies readonly ProjectAppTLS[];

const projectAppTLSSchema = ts.exact<ProjectAppTLS>()(ts.string([...PROJECT_APP_TLS_VALUES]));

interface ProjectAppConfigLocal {
  /** Unset/default uses the standard port; auto selects an available port; worktree adds the host offset. */
  local: { port?: LocalServicePort; tls?: ProjectAppTLS };
}

const projectAppConfigLocalSchema = ts.exact<ProjectAppConfigLocal>()(
  ts.def(
    'ProjectAppConfigLocal',
    ts.robject({
      local: ts.object(
        {
          port: localServicePortSchema,
          tls: projectAppTLSSchema,
        },
        { additionalProperties: false },
      ),
    }),
  ),
);
export type ProjectAppConfig = ProjectAppConfigLocal | ProjectAppConfigExternal;

export const projectAppConfigSchema = ts.exact<ProjectAppConfig>()(
  ts.def(
    'ProjectAppConfig',
    ts.taggedUnion([projectAppConfigLocalSchema, projectAppConfigExternalSchema]),
  ),
);
