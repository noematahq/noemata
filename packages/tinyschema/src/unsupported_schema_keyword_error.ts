import type { JSONSchemaType } from './json_schema.ts';
import { visitSchema } from './visit_schema.ts';

/** A keyword cannot be evaluated by the selected JSON Schema draft. */
export class UnsupportedSchemaKeywordError extends Error {
  constructor(keyword: string) {
    super(
      `${keyword} requires draft 2020-12 validation. Use ts.generic for parameterized schemas targeting draft 2019-09.`,
    );
    this.name = 'UnsupportedSchemaKeywordError';
  }

  static is(error: unknown): error is UnsupportedSchemaKeywordError {
    return error instanceof UnsupportedSchemaKeywordError;
  }
}

/** Rejects native dynamic references without interpreting their spelling in literal data. */
export function assertNoDynamicKeywords(schema: JSONSchemaType): void {
  visitSchema(schema, (node) => {
    for (const keyword of ['$dynamicRef', '$dynamicAnchor']) {
      if (Object.hasOwn(node, keyword)) {
        throw new UnsupportedSchemaKeywordError(keyword);
      }
    }
  });
}
