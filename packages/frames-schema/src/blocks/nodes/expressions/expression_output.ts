import { jsonTypesOverlap, type JSONType } from '@noemata/tinyschema';
import type { ExprId } from './expression_ids.ts';
import { AUTHORED_EXPR_IDS } from './expression_ids.ts';

/**
 * How an expression's output relates to the value type of the position it
 * sits in — the classification that decides what {@link
 * import('../expressible.ts').asExpressibleSchema} does with it.
 *
 * - `polymorphic` — the output *is* the slot type, because the expression
 *   carries authored values through (`@expr/case` branches, a state
 *   expression's `defaults`, an `@expr/literal` payload). These get the slot
 *   threaded into those positions and are admitted everywhere.
 * - `opaque` — the output cannot be known from the definition (a context
 *   read, a template reference, a CEL program). Always admitted; the escape
 *   hatch that keeps every slot authorable.
 * - a {@link JSONType} set — the output is a fixed shape, so the expression
 *   is admitted only where that shape could inhabit the slot.
 */
type ExpressionOutput = 'polymorphic' | 'opaque' | ReadonlySet<JSONType>;

const jsonTypes = (...types: JSONType[]): ReadonlySet<JSONType> => new Set(types);

/**
 * A `Table`, a `Scalar`, an `AutocompleteItem[]` — runtime values with no
 * authored JSON form. They are still *typed* here (rather than left `opaque`)
 * so that a table-producing expression is rejected from, say, a `string`
 * position. Wherever the slot's own value schema is unconstrained — every
 * `Expressible<Table>` uses `ts.any()`, because a Table has no schema — the
 * overlap test widens to "admit", so nothing is wrongly excluded.
 */
const TABLE = jsonTypes('object');
const SCALAR = jsonTypes('string', 'number', 'integer', 'boolean', 'null');

/**
 * Every expression's output classification. Exhaustive over {@link ExprId} —
 * adding an expression without classifying it is a type error.
 *
 * Kept in this leaf module (importing only ids, never schemas or compilers) so
 * both the schema layer and the type layer can read it without pulling in the
 * expression graph.
 *
 * **Hand-maintained, and only exhaustiveness is enforced.** `satisfies` proves
 * every id is classified; nothing proves a classification is *right*. It cannot
 * be derived from each type's `ExpressionInstance<_, TOutput>` either — the
 * query types emit a `Table` class rather than a JSON shape, and `@expr/scalar`
 * emits the `Scalar` class. Treat a new entry as a judgement call and verify it
 * against the instance class by hand;
 * `assertPolymorphicValuePositions` below pins the one part that *is*
 * mechanical.
 */
const EXPRESSION_OUTPUTS = {
  '@expr/case': 'polymorphic',
  '@expr/context': 'polymorphic',
  // The output shape *is* the input shape, with nested expressions substituted
  // in place — so the payload is the slot type.
  '@expr/resolve': 'polymorphic',
  '@expr/literal': 'polymorphic',
  '@expr/local_state': 'polymorphic',
  '@expr/state': 'polymorphic',
  '@expr/url_state': 'polymorphic',
  '@expr/workflow_state': 'polymorphic',

  '@expr/secret': 'opaque',
  '@expr/_fn': 'opaque',
  // Programmatic like `_fn`, but its output is the input table plus the
  // declared columns, so it is a table wherever it appears.
  '@expr/_derive': TABLE,
  // A template always yields a string, but so do `@expr/cel`, `@expr/get`, and
  // `@expr/scalar` — none of which declare it. Classifying handlebars by its
  // real output would ban it from numeric and boolean slots while its
  // indistinguishable siblings stayed admitted, so it stays opaque until the
  // slots that coerce a string declare that they do.
  '@expr/handlebars': 'opaque',
  '@expr/cel': 'opaque',
  '@expr/context_state': 'opaque',
  '@expr/get': 'opaque',
  '@expr/get_context': 'opaque',
  '@expr/json_parse': 'opaque',
  // Runs the expression its source resolves to, whose output is unknown here.
  '@expr/from_expression_json': 'opaque',
  '@expr/raw': 'opaque',
  '@expr/use': 'opaque',
  '@expr/use_lazy': 'opaque',

  '@expr/autocomplete': jsonTypes('array'),
  '@expr/combine_latest': jsonTypes('array'),
  '@expr/concat': jsonTypes('array'),
  '@expr/object': jsonTypes('object'),
  '@expr/scalar': SCALAR,
  '@expr/spread': jsonTypes('object'),
  '@expr/pick': jsonTypes('object'),
  '@expr/omit': jsonTypes('object'),
  '@expr/timerange': jsonTypes('object'),
  // The authored form of a query part: text or `{ sql }` for an expression, a
  // list or an alias map for a select clause, an object for the other kinds.
  '@expr/struct/query': jsonTypes('string', 'array', 'object'),

  '@expr/data_table': TABLE,
  '@expr/empty_table': TABLE,
  '@expr/from_workflows': TABLE,
  '@expr/from_arrays': TABLE,
  '@expr/from_arrow': TABLE,
  '@expr/from_columns': TABLE,
  '@expr/from_connectors': TABLE,
  '@expr/from_view_measures': TABLE,
  '@expr/from_view_tables': TABLE,
  '@expr/from_csv': TABLE,
  '@expr/from_json': TABLE,
  '@expr/from_resources': TABLE,
  '@expr/from_rows': TABLE,
  '@expr/from_secrets': TABLE,
  '@expr/from_settings': TABLE,
  '@expr/from_templates': TABLE,
  '@expr/command': TABLE,
  // Every operator a document can write — densify/derive/map/filter/unnest —
  // yields a Table, and `@expr/cel`/`@expr/json_parse` in operator position
  // yield a column over one. The genuinely unknowable terminator, `@expr/_fn`,
  // is programmatic-only and never appears in an authored pipeline.
  '@expr/pipeline': TABLE,
  '@expr/baseline': TABLE,
  '@expr/changes': TABLE,
  '@expr/color': TABLE,
  '@expr/densify': TABLE,
  '@expr/derive': TABLE,
  '@expr/merge_map': TABLE,
  '@expr/filter': TABLE,
  '@expr/grouping_set': TABLE,
  '@expr/map': TABLE,
  '@expr/nest': TABLE,
  '@expr/paired_query': TABLE,
  '@expr/query': TABLE,
  '@expr/range_query': TABLE,
  '@expr/timeseries_query': TABLE,
  '@expr/unbound_query': TABLE,
  '@expr/unnest': TABLE,
} as const satisfies Record<ExprId, ExpressionOutput>;

/**
 * The expressions whose output is the slot type, so the slot must be threaded
 * into their value positions. A `polymorphic` classification is also admitted
 * everywhere, so one without a threaded value position would be accepted in
 * every slot *and* left unchecked — {@link assertPolymorphicValuePositions}
 * makes that combination impossible to ship.
 */
export const POLYMORPHIC_EXPR_IDS = AUTHORED_EXPR_IDS.filter(
  (id) => EXPRESSION_OUTPUTS[id] === 'polymorphic',
);

/**
 * Fail loudly when a `polymorphic` classification has no value position to
 * thread the slot into. Called by `expressionValuesDefinition`, so the mismatch
 * surfaces the first time any slot is built rather than as silently unvalidated
 * authored JSON.
 */
export function assertPolymorphicValuePositions(threadedIds: readonly string[]): void {
  const missing = POLYMORPHIC_EXPR_IDS.filter((id) => !threadedIds.includes(id));
  if (missing.length > 0) {
    throw new Error(
      `EXPRESSION_OUTPUTS classifies ${missing.join(', ')} as polymorphic, but ` +
        `expressionValuesDefinition declares no value position for them. A polymorphic ` +
        `expression is admitted in every slot, so without one its authored value would ` +
        `never be checked against the slot type.`,
    );
  }
}

/**
 * The expression ids a slot admits, plus the name its shared definitions take.
 *
 * The set is a pure function of the value schema's JSON types (plus any
 * `coerces` widening), and slots cluster hard onto a handful of type
 * signatures — every string-enum prop admits exactly the same ids. Naming the
 * definitions after that signature therefore both dedupes them across slots and
 * keeps the name stable under refactors, where a positional or hash-derived
 * name would churn.
 */
export interface AdmittedExpressions {
  ids: readonly ExprId[];
  /** `{string}` → `String`; scalars widened by a table → `…FromObject`. */
  signature: string;
}

/**
 * Which expressions are authorable in a slot whose value schema has these JSON
 * types, or `null` when that is all of them — a slot admitting everything has
 * nothing to narrow, and emitting the constraint would cost bytes to say so.
 *
 * An expression is admitted when its output *could* inhabit the slot — an
 * overlap test, not containment. `@expr/handlebars` stays legal in an
 * `Expressible<Size>` (a string could be a valid size; the schema can't prove
 * it either way), while `@expr/query` in a `title` is rejected outright.
 * Polymorphic and opaque expressions are always admitted.
 */
export function admittedExpressions(
  valueTypes: ReadonlySet<JSONType> | 'any',
  coerces: readonly JSONType[] | undefined,
): AdmittedExpressions | null {
  const widened =
    coerces === undefined || coerces.length === 0 || valueTypes === 'any'
      ? valueTypes
      : new Set<JSONType>([...valueTypes, ...coerces]);
  const ids = AUTHORED_EXPR_IDS.filter((id) => {
    const output: ExpressionOutput = EXPRESSION_OUTPUTS[id];
    if (output === 'polymorphic' || output === 'opaque') {
      return true;
    }
    return jsonTypesOverlap(output, widened);
  });
  if (ids.length === AUTHORED_EXPR_IDS.length) {
    return null;
  }
  return { ids, signature: admittedSignature(valueTypes, coerces) };
}

function admittedSignature(
  valueTypes: ReadonlySet<JSONType> | 'any',
  coerces: readonly JSONType[] | undefined,
): string {
  const base = valueTypes === 'any' ? 'Any' : [...valueTypes].sort().map(capitalize).join('');
  const widened =
    coerces && coerces.length > 0 ? `From${[...coerces].sort().map(capitalize).join('')}` : '';
  return `${base}${widened}`;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * The output types of a table-producing expression, for a slot that reads a
 * value *out* of a table rather than using the table itself — see
 * `ExpressibleOptions.coerces`.
 */
export const TABLE_OUTPUT_TYPES: readonly JSONType[] = ['object'];
