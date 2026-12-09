import type { createValidatorFromSchema } from '@noemata/tinyschema';
import type { DocumentIssue } from '../store/frame_store_errors.ts';

/** The compiled validator of one schema. */
export type SchemaValidator = ReturnType<typeof createValidatorFromSchema>;

/** A document's structural validity, kept separately from its source diagnostics. */
export interface DocumentSchemaCheck {
  /** Partial documents are not checked against the schema. */
  readonly schema: 'valid' | 'invalid' | 'partial';
  readonly issues: readonly DocumentIssue[];
}
