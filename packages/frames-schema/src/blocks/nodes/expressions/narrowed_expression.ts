import {
  resolveToTaggedUnion,
  ts,
  UnsatisfiableSchemaError,
  type Definition,
  type Document,
  type Schema,
} from '@noemata/tinyschema';
import type { ExprId } from './expression_ids.ts';
import type { AdmittedExpressions } from './expression_output.ts';
import { narrowedExprContextSchema } from './context/context_schema.ts';
import { expressionSchema, type Expression } from './index.ts';

/** The two shared definitions a narrowed slot references. */
export interface NarrowedExpression {
  /**
   * The `Expression` union restricted to the ids the slot admits — what a slot
   * puts in the expression branch instead of the broad union. Because the broad
   * union is then not a schema matching that position at all, an editor offers
   * only the admitted ids rather than offering all of them and flagging the one
   * it suggested.
   */
  head: Definition<Expression>;
  /** The admitted ids, so an inlined `@expr/context` can re-apply them. */
  ids: Definition<ExprId>;
}

/**
 * One pair per (document, type signature). Slots cluster onto a handful of
 * signatures — every string-enum prop admits the same ids — so a shared pair
 * costs each slot a `$ref` rather than a copy of the union.
 *
 * Keyed by the owning document first: a `Definition` belongs to whichever
 * document created it, so handing a `blocks.json` definition to a slot built on
 * another document would emit a cross-document `$ref` the caller never asked
 * for. A `WeakMap` keeps a discarded document — a test harness's own
 * `ts.document(…)` — from pinning its definitions for the process lifetime.
 */
const byDocument = new WeakMap<Document, Map<string, NarrowedExpression>>();

/** Build (or reuse) the shared definitions for one admitted set. */
export function narrowedExpressionDefinitions(
  owner: Document,
  admitted: AdmittedExpressions,
): NarrowedExpression {
  let bySignature = byDocument.get(owner);
  if (!bySignature) {
    bySignature = new Map();
    byDocument.set(owner, bySignature);
  }
  const existing = bySignature.get(admitted.signature);
  if (existing) {
    return existing;
  }

  const ids = owner.def(`ExprIdsFor${admitted.signature}`, ts.string({ enum: [...admitted.ids] }));
  // Lazy: the tagged union this filters is itself lazy (see `index.ts`), and a
  // slot can be declared while the expression graph is still initialising.
  const head = owner.def(
    `ExpressionFor${admitted.signature}`,
    ts.lazy(() => narrowedExpressionUnion(admitted.ids, ids)),
  );

  const narrowed: NarrowedExpression = { head, ids };
  bySignature.set(admitted.signature, narrowed);
  return narrowed;
}

/**
 * The broad union with the non-admitted variants dropped. Every surviving
 * variant still `$ref`s its shared `Expr<Kind>` definition — narrowing decides
 * *which* expressions may appear, never what they contain; a slot's own value
 * bag is what pins the values (see `expression_values.ts`).
 */
function narrowedExpressionUnion(
  admitted: readonly ExprId[],
  ids: Definition<ExprId>,
): Schema<Expression> {
  const union = resolveToTaggedUnion(expressionSchema);
  if (!union) {
    throw new UnsatisfiableSchemaError(
      `narrowedExpressionUnion: the Expression definition is no longer a ts.taggedUnion, ` +
        `so its variants cannot be filtered down to an admitted set.`,
    );
  }
  const admittedKeys = new Set<string>(admitted);
  const wrappers: Schema[] = union
    .getVariants()
    .filter((variant) => admittedKeys.has(variant.key))
    .map((variant) =>
      variant.key === '@expr/context' ? narrowedExprContextSchema(ids) : variant.wrapper,
    );
  // A subset of the variants still produces a subset of `Expression`, but that
  // follows from the runtime filter above, not from the wrapper types — each
  // arm's own variant type is invariant in `Schema`, so the union cannot be
  // rebuilt at `Expression` without asserting it here.
  return ts.taggedUnion(wrappers) as Schema<Expression>;
}
