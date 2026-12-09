/**
 * The types of the generated tag table (`artifacts/ast_tags.ts`), which
 * `scripts/generate_ast_tags.ts` derives from the AST types in `ast.ts`.
 *
 * @module
 */

/**
 * What a field of a shape, or a root, holds in the object tree:
 * - `'string'`: a string, or one of a set of string literals;
 * - `'boolean'`;
 * - `'integer'`: a number that is an unsigned integer below 2^29;
 * - `record`: an object of the shape with that tag;
 * - `family`: an object of one of the variant shapes of that family;
 * - `list`: an array;
 * - `union`: a string, a boolean, a number, an array or an object, each encoded as the member of that JavaScript type.
 */
export type ASTType =
  | 'string'
  | 'boolean'
  | 'integer'
  | { readonly record: number }
  | { readonly family: string }
  | { readonly list: ASTType }
  | { readonly union: readonly ASTType[] };

/** The fields of the records of one tag, and the object that a record decodes to. */
export interface ASTShape {
  /** The key of a variant, or a name derived from the type of a plain object. */
  readonly name: string;
  /**
   * - `plain`: the object `{ field: value, … }`;
   * - `fields`: the variant `{ [name]: { field: value, … } }`;
   * - `value`: the variant `{ [name]: value }`, with the one field `value`.
   */
  readonly form: 'plain' | 'fields' | 'value';
  /** The field names, by field index. */
  readonly fields: readonly string[];
  /** What each field holds, by field index. */
  readonly types: readonly ASTType[];
}
