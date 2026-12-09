import type { JSONSchemaType } from '../json_schema.ts';
import type { Schema } from '../schema.ts';
import { assertNoDynamicKeywords } from '../unsupported_schema_keyword_error.ts';
import { ts } from '../tiny_schema.ts';
import type { SchemaValidator } from './cfworker.ts';
import { CFWORKER_SERIALIZE_DRAFT, validatorFromDocument } from './cfworker.ts';

/** Builds a validator from a tinyschema schema using cfworker's supported draft. */
export function createValidatorFromSchema(
  schema: Schema,
  options?: { $id?: string },
): SchemaValidator {
  return validatorFromDocument(
    ts.standalone(schema, { ...options, draft: CFWORKER_SERIALIZE_DRAFT }),
  );
}

/** Builds a validator from draft 2019-09 JSON Schema. */
export function createValidatorFromJSONSchema(def: JSONSchemaType): SchemaValidator {
  assertNoDynamicKeywords(def);
  return validatorFromDocument(def);
}
