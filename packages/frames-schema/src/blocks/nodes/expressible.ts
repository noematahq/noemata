import type { Definition, JSONType, Schema } from '@noemata/tinyschema';
import { jsonTypesOf, ts } from '@noemata/tinyschema';
import {
  queryValueExpressionTextSchema,
  queryTableExpressionTextSchema,
  type QueryValueExpressionText,
} from '@noemata/sql/structured_query.ts';
import { type Format } from '@noemata/format/format.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ScalarValue } from '@noemata/table/scalar.ts';
import { formatSchema } from '../../format/format.ts';
import { blocksDocument } from '../../schema_documents.ts';
import type { Expression } from './expressions/index.ts';
import { expressionSchema } from './expressions/index.ts';
import {
  exprObjectSchemaForSlot,
  sharedObjectInputSchema as objectInputSchema,
} from './expressions/object/object_schema.ts';
import { admittedExpressions, TABLE_OUTPUT_TYPES } from './expressions/expression_output.ts';
import { expressionValuesDefinition } from './expressions/expression_values.ts';
import { narrowedExpressionDefinitions } from './expressions/narrowed_expression.ts';
import {
  taggedQuerySchema,
  taggedQueryShape,
  type TaggedQuery,
} from './expressions/query/tagged_query.ts';

/**
 * A value that can be either a raw `T` or an `Expression` that
 * resolves to `T` at runtime.
 */
export type Expressible<T> = Expression<T> | (unknown extends T ? never : T);

/**
 * A value position *inside* an expression — an `@expr/case` branch, a state
 * `defaults`, an `@expr/literal` payload — as a function of the slot the
 * expression sits in. This is what makes `Expression<T>` check what an
 * expression carries.
 *
 * Two deliberate differences from {@link Expressible}, and the type layer's
 * depth limit follows from the second:
 *
 * - No conditional, so the unconstrained slot widens to `unknown` (`Expression
 *   | unknown` absorbs) instead of collapsing to `Expression`. A *prop* drops
 *   its value branch there because it has no narrower type to widen to — that
 *   is what makes {@link asExpression} possible — but a position holding plain
 *   data has to widen the other way, or `{ '@expr/state': { defaults: true } }`
 *   stops type-checking the moment the prop is untyped.
 * - The nested expression is the *unparameterized* `Expression`, so
 *   `Expression<T>` never recurses through `T`. TypeScript cannot measure the
 *   variance of a recursive generic alias and falls back to treating the
 *   parameter as invariant, at which point `Expression<Size>` stops being an
 *   `Expression` and every untyped boundary needs a cast. The cost is depth:
 *   TypeScript checks the value a slot holds directly, and the schema — which
 *   does recurse — checks the rest.
 */
export type ExpressibleValue<T> = Expression | T;

/**
 * Discriminator: any object whose properties all start with `@expr/`.
 * Each `Expression` variant has the shape `{ '@expr/<id>': props }`,
 * so this loose check identifies the canonical expression shape
 * without enumerating known IDs. The strict expression schema runs
 * in the `then` branch of `asExpressibleSchema`.
 */
export const expressionShape = ts.exact<unknown>()(
  blocksDocument.def(
    'ExpressionShape',
    ts.raw<unknown>({
      type: 'object',
      minProperties: 1,
      propertyNames: { type: 'string', pattern: '^@expr/' },
    }),
  ),
);

export interface ExpressibleOptions {
  /**
   * Extra JSON types the slot accepts *from an expression only* — for a block
   * that coerces what the expression resolved to rather than using it as-is.
   *
   * An authored literal must still satisfy `valueSchema`; this widens nothing
   * but the set of expressions admitted. The motivating case is
   * `@block/stat`'s `value`: `coerceScalar` reads the sole cell out of a
   * one-row table, so `{ "@expr/query": … }` is a legal reading even though a
   * literal table cannot be written there.
   */
  coerces?: readonly JSONType[];
}

/**
 * Narrow `@expr/object`'s pair to what this slot builds — see
 * {@link exprObjectSchemaForSlot}, which owns the reading; this only supplies
 * the slot-side bindings.
 *
 * `depth` bounds the walk at one level: a derived position is threaded through
 * a plain `Expressible`, not decomposed again. Nothing authored today nests
 * records, and the bound is what makes a self-referential one terminate.
 */
function objectEntryPositions(name: string, valueSchema: Schema, depth: number): Schema | null {
  if (depth > 0) {
    return null;
  }
  return exprObjectSchemaForSlot(valueSchema, {
    expressible: (suffix, schema) =>
      asExpressibleSchema(`${name}${suffix}`, schema, undefined, depth + 1),
    freeKey: expressibleStringSchema,
  });
}

/**
 * Create a `Definition` for `Expressible<T>` — a *slot*: `T` is threaded into
 * every expression that carries an authored value through to its output, and
 * expressions that cannot produce a `T` are excluded.
 *
 * Concretely, in an `Expressible<Size>`: an `@expr/case` must have branches
 * that are themselves `Expressible<Size>`, an `@expr/state` must default to a
 * `Size`, and an `@expr/query` — which yields a table — is rejected outright.
 *
 * An expression-shaped value validates against two definitions, split by what
 * varies:
 *
 * - a *head* — the `Expression` union narrowed to the ids this slot admits,
 *   shared by every slot with the same admitted set. The broad union is not a
 *   matching schema at the position at all, so an editor completes only the
 *   admitted ids instead of offering all 34 and flagging its own suggestion.
 * - a *value bag* — the slot bound into every polymorphic expression's value
 *   positions, one per slot (see {@link expressionValuesDefinition}).
 *
 * Everything else validates against `valueSchema` directly. Everything is
 * built inside a `ts.lazy` so a slot can be declared while the expression graph
 * is still initialising (see `expression_ids.ts`).
 */
export function asExpressibleSchema<T>(
  name: string,
  valueSchema: Schema<T>,
  options?: ExpressibleOptions,
  depth = 0,
): Definition<Expressible<T>> {
  const expressible = blocksDocument.def(
    name,
    ts.lazy((): Schema => {
      // Resolved once: `jsonTypesOf` walks (and forces the lazies of) the value
      // schema, so repeating it would repeat that walk per slot.
      const valueTypes = jsonTypesOf(valueSchema);
      const admitted = admittedExpressions(valueTypes, options?.coerces);

      // An unconstrained value type that admits every expression leaves nothing
      // to narrow and nothing to pin: `@expr/case` branches and state defaults
      // are already "anything". Emitting either would cost bytes per slot to
      // assert nothing, so these keep the plain expression-or-value shape.
      if (!admitted && valueTypes === 'any') {
        return ts.ifThenElse(
          expressionShape,
          ts.lazy(() => expressionSchema),
          valueSchema,
        );
      }

      const head = admitted
        ? narrowedExpressionDefinitions(blocksDocument, admitted).head
        : ts.lazy(() => expressionSchema);
      const values = expressionValuesDefinition(
        (schema) => blocksDocument.def(`${name}Values`, schema),
        valueSchema,
        expressible,
      );
      // `@expr/object` builds an object *from* the slot rather than carrying it
      // through, so it is not in the polymorphic value bag — that bag is
      // admitted everywhere, and this is admitted only where an object could
      // inhabit the slot. Adding it as its own member keeps it out of the ids a
      // `string` slot offers.
      const members: Schema[] = [head, values];
      // TODO: this should be a bag keyed by expression id, each entry binding
      // the slot through that expression's own factory —
      // `buildExpressionValuesGeneric` already is exactly that, and is the model
      // to copy. What it cannot be is the *same* bag: it is an unconditional
      // `allOf` member at every slot, which is right for a polymorphic
      // expression (output type = slot type, admitted everywhere) and wrong for
      // one that builds an object, which belongs only where an object can
      // inhabit the slot. `expressible_completions.test.ts` pins that a `Size`
      // slot offers neither. So: a second generic of the same shape,
      // instantiated over the admitted slot-building ids, reaching
      // `createExprObjectSchema` through the registry instead of naming it here.
      //
      // `@expr/spread` is the outstanding member: it arrives only through
      // `head`, so its parts are never checked against the slot they build.
      // Binding it needs `Partial` semantics — a part is not required to be
      // complete, only the merge is — which is why it is not simply added.
      if (!admitted || admitted.ids.includes('@expr/object')) {
        members.push(
          ts.object({
            '@expr/object': objectEntryPositions(name, valueSchema, depth) ?? objectInputSchema,
          }),
        );
      }
      return ts.ifThenElse(expressionShape, ts.allOf(members), valueSchema);
    }),
  ) as Definition<Expressible<T>>;
  return expressible;
}

export type ExpressibleString = Expressible<string>;

export const expressibleStringSchema = ts.exact<ExpressibleString>()(
  asExpressibleSchema('ExpressibleString', ts.string()),
);

export type ExpressibleNumber = Expressible<number>;

export const expressibleNumberSchema = ts.exact<ExpressibleNumber>()(
  asExpressibleSchema('ExpressibleNumber', ts.number()),
);

export type ExpressibleBoolean = Expressible<boolean>;

export const expressibleBooleanSchema = ts.exact<ExpressibleBoolean>()(
  asExpressibleSchema('ExpressibleBoolean', ts.boolean()),
);

/**
 * How a value renders, as a slot. An expression here makes the *presentation*
 * conditional — a currency that follows the reader's account, a unit that
 * follows a toggle — which a literal `Format` cannot express, since the choice
 * is only known once the surrounding state resolves.
 */
export type ExpressibleFormat = Expressible<Format>;

export const expressibleFormatSchema = ts.exact<ExpressibleFormat>()(
  asExpressibleSchema('ExpressibleFormat', formatSchema),
);

export type ExpressibleUnknown = Expressible<unknown>;

export const expressibleUnknownSchema = ts.exact<ExpressibleUnknown>()(
  asExpressibleSchema('ExpressibleUnknown', ts.any()),
);

/**
 * The same definition as {@link expressibleUnknownSchema}, at the type a *value
 * position* sees: `ExpressibleValue<unknown>` widens to `unknown`, where the
 * prop type `Expressible<unknown>` collapses to `Expression`. One schema, two
 * views — the assertion is the only place that says so, which is why it lives
 * here rather than at each position that needs it.
 */
export const expressibleValueSchema = expressibleUnknownSchema as Definition<unknown>;

/**
 * A scale's `domain` — the vocabulary that orders a categorical scale, so it is
 * expressible for the same reason `label` is: a chart whose breakdown is chosen
 * at runtime has a different vocabulary per choice, and the domain is what
 * decides band order, stack layering and legend order.
 */
export type ExpressibleDomain = Expressible<(string | number)[]>;

export const expressibleDomainSchema = ts.exact<ExpressibleDomain>()(
  asExpressibleSchema('ExpressibleDomain', ts.array(ts.oneOf([ts.string(), ts.number()]))),
);

/**
 * A SQL scalar expression as a slot — a column name or an aggregate, or an
 * expression resolving to one. This is what lets a chart's measure or breakdown
 * follow a control instead of the frame carrying one near-identical block per
 * choice.
 *
 * A distinct definition from {@link ExpressibleString}, even though both are
 * `Expressible<string>`: `queryTextKindAtPath` identifies a query-text position
 * by the *definition* it resolves to, so SQL completion is offered here and not
 * in a plain string slot.
 *
 * Every consumer must resolve this before it reaches a query — an expression
 * cannot be compiled to SQL. See `useResolvedFields`.
 */
export type ExpressibleQueryValueExpressionText = Expressible<QueryValueExpressionText>;

export const expressibleQueryValueExpressionTextSchema =
  ts.exact<ExpressibleQueryValueExpressionText>()(
    asExpressibleSchema('ExpressibleQueryValueExpressionText', queryValueExpressionTextSchema),
  );

export type ExpressibleIterable = Expressible<Iterable<unknown>>;

// `ts.any()` infers as `unknown`, but `ExpressibleIterable` expects
// `Iterable<unknown>` — a genuine value-type mismatch the strict check
// catches. The annotation falls back to structural invariance.
export const expressibleIterableSchema: Definition<ExpressibleIterable> = asExpressibleSchema(
  'ExpressibleIterable',
  ts.any(),
);

export type ExpressibleScalar = Expressible<ScalarValue>;

export const expressibleScalarSchema = ts.exact<ExpressibleScalar>()(
  asExpressibleSchema(
    'ExpressibleScalar',
    ts.oneOf([ts.null(), ts.boolean(), ts.number(), ts.string()]),
    // A reading may be *derived* from a query: `coerceScalar` takes the sole
    // cell of a one-row table. So table-producing expressions are admitted
    // here, even though an authored literal must be a bare scalar.
    { coerces: TABLE_OUTPUT_TYPES },
  ),
);

/**
 * A data-source `from`: literal `Table` data, an `Expression` resolving to a
 * `Table`, a {@link TaggedQuery} query description the block composes as a
 * sub-query, or a bare string naming a table / CTE / context-bound query
 * result (resolved as a table reference — what lets `from: "spans"` reference
 * a surrounding `@block/context` query, consistently across `@block/plot`,
 * `@block/waterfall`, `@block/stat`, `@block/table`, etc.).
 *
 * The tagged form (`{ query: … }`) and an `@expr/query` expression are the two
 * ends of the compose-vs-evaluate split: the former lets a paginating block
 * push its slice into one statement (DB-side); the latter hands the block an
 * already-materialised `Table` to page in memory.
 */
export type ExpressibleDataTable = Expressible<Table | string> | TaggedQuery;

// The value branch (non-`@expr/` shapes) routes a tagged query to its strict
// schema, gives strings their table-reference role, and leaves table values as
// `ts.any()` — same `ts.any() vs Table` mismatch as `expressibleIterableSchema`.
// Both tagged references are `ts.lazy` so the query-schema import cycle resolves
// on first use, not at module init (see `expression_structured_query.ts`).
export const expressibleDataTableSchema: Definition<ExpressibleDataTable> = asExpressibleSchema(
  'ExpressibleDataTable',
  ts.ifThenElse(
    ts.lazy(() => taggedQueryShape),
    ts.lazy(() => taggedQuerySchema),
    ts.ifThenElse(ts.string(), queryTableExpressionTextSchema, ts.any()),
  ),
) as Definition<ExpressibleDataTable>;
