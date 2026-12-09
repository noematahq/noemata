import { ts } from '@noemata/tinyschema';

/**
 * The integration whose pack installed an authored file. A file without the
 * field was written by a user. The pack manifest determines which files a
 * pack manages.
 */
export type Provenance = { integration: { id: string } };

export const provenanceSchema = ts.exact<Provenance>()(
  ts.object(
    { integration: ts.robject({ id: ts.string() }) },
    {
      required: ['integration'],
      additionalProperties: false,
      description:
        'The integration whose pack installed this file. A file without the field was written by a user.',
    },
  ),
);
