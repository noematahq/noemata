import { ts, type Schema } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';

/** Reads the value of `from` at a dot-separated `path`. */
export interface ExprGetFrom {
  from: Expression;
  /** The non-empty dot-separated path to read; without one, the value of `from`. */
  path?: string;
}

/**
 * A dot-separated path whose first segment names a context key, or an
 * {@link ExprGetFrom}.
 */
export type ExprGetInput = string | ExprGetFrom;

export type ExprGet = {
  '@expr/get': ExprGetInput;
};

export const exprGetSchema = ts.exact<ExprGet>()(
  blocksDocument.def(
    'ExprGet',
    ts.robject({
      '@expr/get': ts.oneOf([
        ts.string(),
        ts.object(
          {
            from: ts.lazy((): Schema<Expression> => expressionSchema),
            path: ts.string({ minLength: 1 }),
          },
          { required: ['from'], additionalProperties: false },
        ),
      ]),
    }),
  ),
);
