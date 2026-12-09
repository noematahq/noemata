import { coalesceSchemaErrors, createValidatorFromSchema, type Schema } from '@noemata/tinyschema';
import type { SourceDocument, SourceLocatableDocument } from '../document/source_document.ts';
import type { DocumentSchemaCheck, SchemaValidator } from '../document/document_schema_check.ts';
import {
  FrameValidationError,
  holdsPartialValue,
  jsonSyntaxIssues,
  type DocumentIssue,
} from './frame_store_errors.ts';

/**
 * What a schema check reads from a document: the value, the syntax error and
 * the materialization issues of its sources, and the check its definition
 * node keeps. A parsed file and a `MergedDocument` both provide it.
 */
type SchemaCheckedDocument = SourceLocatableDocument &
  Pick<
    SourceDocument<unknown>,
    'definition' | 'materializationIssues' | 'schemaCheck' | 'syntaxError'
  >;

/**
 * A check of a whole file against `schema`, which throws
 * {@link FrameValidationError} under `id` with every issue found. The
 * validator is built on first use, because a schema pulls the block and
 * expression library in when it compiles.
 */
export function fileSchemaCheck(
  schema: Schema,
  $id: string,
): (document: SchemaCheckedDocument, id: string) => void {
  let validator: SchemaValidator | null = null;
  return (document, id) => {
    validator ??= createValidatorFromSchema(schema, { $id });
    const issues = collectSchemaIssues(document, validator);
    if (issues.length > 0) {
      throw new FrameValidationError(id, document, issues);
    }
  };
}

/**
 * Returns the document's JSON syntax, materialization, and schema issues.
 * Coalesces per-keyword schema errors into source-pointed issues. The
 * definition node of `document` keeps the result for repeated validation.
 */
export function collectSchemaIssues(
  document: SchemaCheckedDocument,
  validator: SchemaValidator,
): DocumentIssue[] {
  return [...collectSchemaCheck(document, validator).issues];
}

/** Retains schema validity independently of syntax and materialization diagnostics. */
export function collectSchemaCheck(
  document: SchemaCheckedDocument,
  validator: SchemaValidator,
): DocumentSchemaCheck {
  return document.schemaCheck(validator, () => computeSchemaCheck(document, validator));
}

function computeSchemaCheck(
  document: SchemaCheckedDocument,
  validator: SchemaValidator,
): DocumentSchemaCheck {
  const issues: DocumentIssue[] = [
    ...jsonSyntaxIssues(document),
    ...document.materializationIssues,
  ];
  // Validating a partial value reports the parts that the parser could not recover as missing.
  if (holdsPartialValue(document)) {
    return { schema: 'partial', issues };
  }

  const result = validator.validate(document.definition);
  if (!result.valid) {
    const coalesced = coalesceSchemaErrors(result.errors);
    if (coalesced.length === 0) {
      // Fail-safe: cfworker reported invalid but every leaf coalesced away (e.g.
      // a future schema shape where every emitted unit is a wrapper). Without
      // this the failure would be silently dropped — surface a root issue.
      issues.push({
        kind: 'schema',
        message: 'Document failed schema validation but no specific issue could be surfaced.',
        pointer: '',
      });
    } else {
      for (const issue of coalesced) {
        issues.push({ kind: 'schema', message: issue.message, pointer: issue.pointer });
      }
    }
  }

  return { schema: result.valid ? 'valid' : 'invalid', issues };
}
