import { dereference, validate, type Schema, type ValidationResult } from '@cfworker/json-schema';
import type { JSONSchemaDraft, JSONSchemaType } from '../json_schema.ts';
import { pruneUnevaluatedPropertyErrors } from './unevaluated_property_errors.ts';

/** Draft used to serialize schemas for the cfworker validator. */
export const CFWORKER_SERIALIZE_DRAFT: JSONSchemaDraft = 'draft/2019-09';

/** Draft used by cfworker's validation function. */
const CFWORKER_VALIDATOR_DRAFT = '2019-09' as const;

/** A cfworker validator that preserves missing-field diagnostics for composed objects. */
export class SchemaValidator {
  private readonly schema: Schema | boolean;
  private readonly lookup: Record<string, Schema | boolean>;

  constructor(schema: JSONSchemaType) {
    this.schema = schema;
    this.lookup = dereference(schema);
  }

  /** Validates an instance and removes declared-key follow-ons from missing-field failures. */
  validate(instance: unknown): ValidationResult {
    const result = validate(instance, this.schema, CFWORKER_VALIDATOR_DRAFT, this.lookup);
    if (!result.valid) {
      result.errors = pruneUnevaluatedPropertyErrors(result.errors, this.schema, this.lookup);
    }
    return result;
  }

  /** Registers a referenced document under its own ID or an explicit ID. */
  addSchema(schema: JSONSchemaType, id?: string): void {
    dereference(id ? { ...schema, $id: id } : schema, this.lookup);
  }
}

/** Creates a cfworker validator for a serialized JSON Schema document. */
export function validatorFromDocument(doc: JSONSchemaType): SchemaValidator {
  return new SchemaValidator(doc);
}
