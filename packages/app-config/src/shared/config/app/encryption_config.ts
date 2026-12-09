import { type Schema, ts } from '@noemata/tinyschema';

/** A 256-bit encryption key encoded as hexadecimal. */
const encryptionKeySchema: Schema<string> = ts.string({
  minLength: 64,
  maxLength: 64,
  pattern: '^[0-9a-fA-F]+$',
});

export interface EncryptionConfig {
  /** Server session encryption and authentication key. */
  server_key: string;
  /** Managed credential encryption key; null disables credential encryption. */
  credential_key: string | null;
}

export const encryptionConfigSchema = ts.exact<EncryptionConfig>()(
  ts.robject({
    server_key: encryptionKeySchema,
    credential_key: ts.oneOf([encryptionKeySchema, ts.null()]),
  }),
);
