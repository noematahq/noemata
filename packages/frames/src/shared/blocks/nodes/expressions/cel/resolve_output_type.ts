import type { DataType } from '@uwdata/flechette';
import { bool, float64, int64, nullType, Type, utf8 } from '@uwdata/flechette';
import type { ASTNode } from '@marcbachmann/cel-js';
import { resolveAggregator } from './aggregates.ts';
import type { CELSchema } from './schema.ts';
import { DYN, isDyn, type CELType } from './types.ts';

/**
 * Statically resolve the output type of a CEL expression from its AST
 * and the surrounding {@link CELSchema}, so the caller can declare the
 * output column's type up front (no extra sampling pass).
 *
 * Rules per node:
 * - Literal: `int64` / `float64` / `utf8` / `bool` per JS typeof.
 * - Identifier: schema column type, else context-var type, else
 *   `nullType()`.
 * - Arithmetic (`+ - * / %`) and ternary / `coalesce` / `if_else`:
 *   {@link promote} the two operand types (SQL-style: Int + Float → Float).
 * - Comparisons, logical, `in`: always `bool`.
 * - Unary minus: type of operand.
 * - `json(x)`, member / index access, `map` / `list` literals: {@link DYN}
 *   (dynamic — value/shape known only at runtime).
 * - Other stdlib calls: `nullType()` (deferred).
 *
 * `DYN` and `nullType()` both mean "no concrete static type"; the row
 * evaluator infers a concrete Arrow type from the actual cell values
 * (or throws {@link HeterogeneousColumnError} if branches disagree).
 * They differ for static reasoning only — see {@link DYN}.
 */
export function resolveOutputType(ast: ASTNode, schema: CELSchema): CELType {
  return walk(ast, schema);
}

function walk(node: ASTNode, schema: CELSchema): CELType {
  switch (node.op) {
    case 'value':
      return typeFromLiteral(node.args);
    case 'id': {
      const name = node.args;
      return schema.columns[name] ?? schema.contextVars?.[name] ?? nullType();
    }
    case '+':
    case '-':
    case '*':
    case '/':
    case '%':
      return promote(walk(node.args[0], schema), walk(node.args[1], schema));
    case '==':
    case '!=':
    case '<':
    case '<=':
    case '>':
    case '>=':
    case '&&':
    case '||':
    case '!_':
    case 'in':
      return bool();
    case '-_':
      return walk(node.args, schema);
    case '?:':
      return promote(walk(node.args[1], schema), walk(node.args[2], schema));
    case '.':
    case '.?':
    case '[]':
    case '[?]':
      // Field / index access yields a dynamic value — we don't carry
      // struct shapes, so the accessed type is only known at runtime.
      return DYN;
    case 'map':
    case 'list':
      // Structured literals (objects / arrays).
      return DYN;
    case 'call': {
      const [name, args] = node.args;
      // An aggregate's output type is the aggregator's, independent of its
      // argument (e.g. `mean` is always Float, even over an Int column).
      const aggregator = resolveAggregator(name);
      if (aggregator) {
        return aggregator.outputType;
      }
      if ((name === 'coalesce' || name === 'if_else') && args.length >= 2) {
        // coalesce(a,b): result is promote(a,b). if_else(cond,t,e):
        // result is promote(t,e); cond's type is ignored.
        const lhs = name === 'coalesce' ? args[0] : args[1];
        const rhs = name === 'coalesce' ? args[1] : args[2];
        return promote(walk(lhs, schema), walk(rhs, schema));
      }
      // `json(x)` decodes to a dynamic value (object / array / primitive).
      if (name === 'json') {
        return DYN;
      }
      // Other stdlib calls return `nullType()` here — the row-eval
      // boundary infers a concrete type from the actual values
      // (sufficient for the common case where the stdlib function's
      // return is uniform, e.g. `int(x)` always returns bigint).
      return nullType();
    }
    default:
      return nullType();
  }
}

const NULL: DataType = nullType();

function typeFromLiteral(value: unknown): DataType {
  if (value === null || value === undefined) return NULL;
  if (typeof value === 'bigint') return int64();
  if (typeof value === 'number') return float64();
  if (typeof value === 'string') return utf8();
  if (typeof value === 'boolean') return bool();
  return NULL;
}

/**
 * SQL-style type promotion for `coalesce`/`if_else`/ternary branches.
 *
 * A `DYN` operand makes the whole result `DYN`: the dynamic value's type
 * isn't known at compile time, so the result must defer to runtime
 * inference rather than commit to the concrete sibling. Committing would
 * crash the column build when the dynamic value turns out incompatible —
 * e.g. `coalesce(json(x).a, 0)` over a row where `a` is a string would
 * try to build an `Int` column from a string. Otherwise promote the two
 * concrete Arrow operands (Null yields to the other; Int + Float → Float).
 */
function promote(a: CELType, b: CELType): CELType {
  if (isDyn(a) || isDyn(b)) {
    return DYN;
  }
  return promoteArrow(a, b);
}

/**
 * Promotion between two concrete Arrow operands:
 * - either side null → the other side (keeps the concrete one)
 * - same typeId → pick the more specific operand (column refs carry
 *   width info that literal-derived types don't)
 * - Int + Float → Float
 * - anything else → null (caller falls back to row-eval inference,
 *   which may then throw on genuine heterogeneity)
 */
function promoteArrow(a: DataType, b: DataType): DataType {
  if (isUnknownArrow(a)) return b;
  if (isUnknownArrow(b)) return a;
  if (a.typeId === b.typeId) {
    // Prefer the operand with more structural information. For Int
    // types Flechette stores `bitWidth`/`signed`; the schema-derived
    // side has these, the literal-derived side uses our canonical
    // int64()/float64() defaults. Returning either is type-correct;
    // we pick `a` when both look equally specific.
    return a;
  }
  if (a.typeId === Type.Int && b.typeId === Type.Float) return b;
  if (a.typeId === Type.Float && b.typeId === Type.Int) return a;
  return NULL;
}

function isUnknownArrow(t: DataType): boolean {
  return t.typeId === Type.Null;
}
