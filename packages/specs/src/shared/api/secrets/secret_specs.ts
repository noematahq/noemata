import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { conflictErrorResponse, defaultErrorResponses } from '../common/errors.ts';

/**
 * A secret declaration path, such as `@frames/slack.secret.json`, and the
 * source that the declaration selects.
 */
export interface CredentialDeclarationDTO {
  path: string;
  source: { managed: { revision: string } } | { env: { name: string } };
}

/** The most declarations one status request may name. */
export const MAX_CREDENTIAL_STATUS_DECLARATIONS = 1000;

export interface CredentialStatusRequest {
  declarations: CredentialDeclarationDTO[];
}

/**
 * Whether the server can resolve a declaration's value: `available`,
 * `missing`, `deleted` for a deleted managed revision, or `unavailable` when
 * the server has no credential store for the declaration's scope or does not
 * allow environment secrets.
 */
export type CredentialAvailabilityDTO = 'available' | 'missing' | 'deleted' | 'unavailable';

export interface CredentialStatusResponse {
  /** One status per declaration, in the order of the request. */
  statuses: CredentialAvailabilityDTO[];
}

const credentialDeclarationSchema = ts.exact<CredentialDeclarationDTO>()(
  ts.robject({
    path: ts.string(),
    source: ts.taggedUnion([
      ts.robject(
        { managed: ts.robject({ revision: ts.string() }) },
        { additionalProperties: false },
      ),
      ts.robject({ env: ts.robject({ name: ts.string() }) }, { additionalProperties: false }),
    ]),
  }),
);

/**
 * Reads the availability of declared credentials with the requesting user's
 * database account and the server's environment. Values are never returned.
 * An invalid path or revision returns `400`.
 */
export const PostCredentialStatusSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<CredentialStatusRequest>()(
        ts.robject({
          declarations: ts.array(credentialDeclarationSchema, {
            maxItems: MAX_CREDENTIAL_STATUS_DECLARATIONS,
          }),
        }),
      ),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<CredentialStatusResponse>()(
          ts.robject({
            statuses: ts.array(
              ts.string({ enum: ts.enum('available', 'missing', 'deleted', 'unavailable') }),
            ),
          }),
        ),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

/**
 * What the server can do with one kind of credential: `write` sets, deletes,
 * and checks values, `status` only checks them, and `none` does neither.
 */
export type CredentialAccessDTO = 'write' | 'status' | 'none';

export interface CredentialCapabilitiesDTO {
  managed: { local: CredentialAccessDTO; shared: CredentialAccessDTO };
  env: CredentialAccessDTO;
}

const credentialAccessSchema = ts.string({ enum: ts.enum('write', 'status', 'none') });

/** Returns the requesting user's access to each kind of credential on the server. */
export const GetCredentialCapabilitiesSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<CredentialCapabilitiesDTO>()(
          ts.robject({
            managed: ts.robject({ local: credentialAccessSchema, shared: credentialAccessSchema }),
            env: credentialAccessSchema,
          }),
        ),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

export interface SetCredentialRequest {
  declaration: CredentialDeclarationDTO;
  /** The credential value. The server encrypts managed values; the request body is never logged. */
  value: string;
}

/**
 * Stores a value for the source that a declaration selects: at a managed
 * revision without a record, or in an environment variable in the server's
 * env file. Returns `403` when the server cannot write that kind of
 * credential, and `409` when the revision already has a record or the process
 * environment sets the variable.
 */
export const PostSetCredentialSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<SetCredentialRequest>()(
        ts.robject({
          declaration: credentialDeclarationSchema,
          value: ts.string({ minLength: 1 }),
        }),
      ),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: ts.robject({}) }) }),
    ...conflictErrorResponse,
    ...defaultErrorResponses,
  }),
});

export interface DeleteCredentialRequest {
  declaration: CredentialDeclarationDTO;
}

/**
 * Deletes the value of the source that a declaration selects: tombstones the
 * managed revision, or removes the variable from the server's env file.
 * Returns `403` when the server cannot write that kind of credential.
 */
export const PostDeleteCredentialSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<DeleteCredentialRequest>()(
        ts.robject({ declaration: credentialDeclarationSchema }),
      ),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: ts.robject({}) }) }),
    ...conflictErrorResponse,
    ...defaultErrorResponses,
  }),
});

export const SecretSpecs = oats.paths({
  '/internal/secrets/status': oats.path({ post: PostCredentialStatusSpec }),
  '/internal/secrets/capabilities': oats.path({ get: GetCredentialCapabilitiesSpec }),
  '/internal/secrets/set': oats.path({ post: PostSetCredentialSpec }),
  '/internal/secrets/delete': oats.path({ post: PostDeleteCredentialSpec }),
});
