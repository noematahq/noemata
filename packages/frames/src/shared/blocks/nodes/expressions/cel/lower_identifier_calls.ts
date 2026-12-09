import type { ASTNode } from '@marcbachmann/cel-js';
import { asIdentifier, rewriteChildren } from './ast_rewrite.ts';
import { CELSyntaxError } from './cel_errors.ts';

/** The macro that spells an identifier as a string. */
const ID_MACRO = 'id';

/**
 * Lower `id("…")` calls to bare identifier nodes.
 *
 * `id("name")` is how an expression references a column or context key
 * whose name isn't spellable as a CEL identifier — one holding spaces,
 * dots, or dashes. Written inline, `http.status_code` parses as member
 * access on `http`; `id("http.status_code")` names the column itself.
 *
 * Rewriting it before anything else reads the AST means every later
 * stage — identifier extraction, schema validation, output-type
 * resolution, common-subexpression elimination, the row compiler —
 * sees precisely what an inline identifier produces, with no special
 * cases. `id("x")` and `x` compile to the same closure.
 *
 * The name must be a string literal: identifiers are extracted and
 * bound to columns / context values before a single row is evaluated,
 * so a computed name has nothing to resolve against. Anything else
 * throws {@link CELSyntaxError}; wrong arity is already rejected by
 * `validateCELFunctions`.
 *
 * The receiver form `x.id("y")` is rejected here too. It parses as an
 * `rcall`, which this pass leaves alone, so without the guard it would
 * survive to the row compiler and die there against the STDLIB lookup
 * — an opaque `rcall:id` type error instead of the guidance below.
 */
export function lowerIdentifierCalls(expression: string, ast: ASTNode): ASTNode {
  return lower(ast);

  function lower(node: ASTNode): ASTNode {
    if (node.op === 'rcall' && node.args[0] === ID_MACRO) {
      throw new CELSyntaxError(
        expression,
        `${ID_MACRO}() is not a method — write ${ID_MACRO}("name") to reference an identifier by name`,
      );
    }
    if (node.op !== 'call' || node.args[0] !== ID_MACRO) {
      return rewriteChildren(node, lower);
    }
    const [name] = node.args[1];
    if (name?.op !== 'value' || typeof name.args !== 'string') {
      throw new CELSyntaxError(
        expression,
        `${ID_MACRO}() takes a string literal — e.g. ${ID_MACRO}("http.status_code") — because the name is resolved before any row is evaluated`,
      );
    }
    return asIdentifier(node, name.args);
  }
}
