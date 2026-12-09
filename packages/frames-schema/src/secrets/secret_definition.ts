import { ts } from '@noemata/tinyschema';
import { secretsDocument } from '../schema_documents.ts';
import { SECRET_ENV_NAME_PATTERN } from './secret_env_name.ts';
import { SECRET_REVISION_PATTERN } from './secret_revision.ts';

/** A declaration identifies credential material stored outside authored files. */
export interface SecretDefinition {
  $schema?: string;
  description?: string;
  /** Credential backend; managed sources pin an immutable revision. */
  source: { managed: { revision: string } } | { env: { name: string } };
}

/** An opaque credential reference normalized relative to its authoring document. */
export type SecretInput = {
  '@expr/secret': string;
};

export const secretInputSchema = ts.exact<SecretInput>()(
  secretsDocument.def(
    'SecretInput',
    ts.robject(
      {
        '@expr/secret': ts.string({ minLength: 1, pattern: '\\.secret\\.json$' }),
      },
      { additionalProperties: false },
    ),
  ),
);

export const secretDefinitionSchema = ts.exact<SecretDefinition>()(
  secretsDocument.def(
    'Secret',
    ts.object(
      {
        $schema: ts.string(),
        description: ts.string(),
        source: ts.taggedUnion([
          ts.robject(
            {
              managed: ts.robject(
                {
                  revision: ts.string({
                    minLength: 1,
                    maxLength: 128,
                    pattern: SECRET_REVISION_PATTERN,
                  }),
                },
                { additionalProperties: false },
              ),
            },
            { additionalProperties: false },
          ),
          ts.robject(
            {
              env: ts.robject(
                { name: ts.string({ pattern: SECRET_ENV_NAME_PATTERN }) },
                { additionalProperties: false },
              ),
            },
            { additionalProperties: false },
          ),
        ]),
      },
      { required: ['source'], additionalProperties: false },
    ),
  ),
);
