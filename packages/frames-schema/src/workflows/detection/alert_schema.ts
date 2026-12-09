import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  queryOrderByExpressionSchema,
  queryOrderByNamesSchema,
  queryOrderByValueSchema,
} from '@noemata/sql/structured_query.ts';
import type { QueryOrderByAll, QueryOrderByClause } from '@noemata/sql/structured_query.ts';
import {
  asExpressibleSchema,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { EmitKind, EmitValue, ExprEmitProps } from '../../effects/emit_schema.ts';
import { emitKindSchema, emitValueSchema, exprEmitPropsSchema } from '../../effects/emit_schema.ts';
import { workflowsDocument } from '../../schema_documents.ts';
import type { AlertLevel } from '../records/record_severity.ts';
import { ALERT_LEVELS } from '../records/record_severity.ts';
import type { WorkflowDuration } from '../workflow_duration.ts';
import { workflowDurationSchema } from '../workflow_duration.ts';

/**
 * How a level's condition is authored: a bare condition is `enter`, with
 * `leave` defaulting to its negation; spelling both is hysteresis. `T` is the
 * variant's condition vocabulary (a comparator for `threshold`, predicate
 * text for others) — the variant lowers both sides to 0/1 columns in the
 * evaluation query, so the machine never sees `T`.
 */
export type AlertStateTransition<T> = T | { enter: T; leave?: T };

/**
 * How long a condition must hold: an occurrence count (number), or elapsed
 * time (duration, judged against occurrence timestamps — robust under missed
 * occurrences).
 */
export type AlertPersistence = number | WorkflowDuration;

/**
 * `true` (the default) enables a log record for each alert transition and a
 * sparse `noemata.alert.level` gauge. The gauge emits one point per firing
 * evaluation and one final zero on resolution. Each point carries
 * `noemata.alert.fired_at` and `noemata.alert.level_since`. One-shot defaults
 * omit the gauge. `false` or `[]`
 * disables both outputs. An authored emit replaces the defaults. An array
 * accepts leaf {@link EmitKind}s only; author `multi` as a single emit to
 * preserve its row-set context.
 */
export type AuthoredAlertEmit = boolean | ExprEmitProps | EmitKind[];

/**
 * The variant-independent alert lifecycle configuration (`alert` block of a
 * stateful detection variant, dev-docs/detections.md §3).
 */
export interface AlertStateDefinition<T> {
  /**
   * `up` gates a quiet instance entering, `down` gates a firing instance
   * leaving. A bare value is `up`. Default 1 occurrence both ways.
   */
  for?: AlertPersistence | { up?: AlertPersistence; down?: AlertPersistence };
  /**
   * At least one level; critical > warning > info. Level changes of an
   * already-firing instance are immediate — `for.up` gates only
   * quiet → firing.
   */
  levels: Partial<Record<AlertLevel, AlertStateTransition<T>>>;
  /**
   * A previously-seen instance absent from this evaluation: `resolve`
   * (default) treats absence as clear, `hold` freezes level and counters —
   * including duration-based `for` gates, which do not advance while held.
   */
  no_data?: 'resolve' | 'hold';
  /**
   * Cap on tracked instances. Tracked instances keep their slot until they
   * resolve; new instances are admitted worst-first only while under the
   * cap. The cap bounds machine state only — rows it rejects still reach
   * authored emits.
   */
  limit?: number;
  /** The admission ranking under `limit`; row order wins over the default ranking. */
  order_by?: AlertOrderBy;
  /** Overrides the generated transition-record body. */
  body?: EmitValue;
  /**
   * The authored alert-lifecycle emit. Planning resolves it for transition
   * records and alert metrics.
   */
  emit?: AuthoredAlertEmit;
}

export interface AuthoredAlertStateDefinition<T> extends Omit<
  AlertStateDefinition<T>,
  'for' | 'no_data' | 'limit' | 'order_by' | 'emit'
> {
  for?: Expressible<
    AlertPersistence | { up?: Expressible<AlertPersistence>; down?: Expressible<AlertPersistence> }
  >;
  no_data?: Expressible<'resolve' | 'hold'>;
  limit?: Expressible<number>;
  order_by?: Expressible<AlertOrderBy>;
  emit?: AuthoredAlertEmit;
}

export const authoredAlertEmitSchema = ts.exact<AuthoredAlertEmit>()(
  workflowsDocument.def(
    'AuthoredAlertEmit',
    ts.oneOf([ts.boolean(), exprEmitPropsSchema, ts.array(emitKindSchema, { minItems: 1 })]),
  ),
);

/** The configured levels, highest rank first — the machine's walk order. */
export function configuredAlertLevels<T>(definition: AlertStateDefinition<T>): AlertLevel[] {
  return ALERT_LEVELS.filter((level) => definition.levels[level] !== undefined);
}

/**
 * A level condition spelled as data rather than SQL — recordable as
 * `alert.condition.*` attributes and renderable as lines and bands in the
 * UI. `between` alerts while the value is inside the band, `outside` while
 * it is outside it.
 */
export type ValueComparator<Operand = number> =
  | { above: Operand }
  | { below: Operand }
  | { between: [Operand, Operand] }
  | { outside: [Operand, Operand] };

export type WorkflowValueComparator = ValueComparator<Expressible<number>>;

const comparatorOperand = asExpressibleSchema('WorkflowComparatorOperand', ts.number());
const comparatorBand = ts.tuple([comparatorOperand, comparatorOperand]);

export const resolvedValueComparatorSchema = ts.exact<ValueComparator>()(
  ts.taggedUnion([
    ts.robject({ above: ts.number() }),
    ts.robject({ below: ts.number() }),
    ts.robject({ between: ts.tuple([ts.number(), ts.number()]) }),
    ts.robject({ outside: ts.tuple([ts.number(), ts.number()]) }),
  ]),
);

export const valueComparatorSchema = ts.exact<WorkflowValueComparator>()(
  workflowsDocument.def(
    'ValueComparator',
    ts.taggedUnion([
      ts.robject({ above: comparatorOperand }),
      ts.robject({ below: comparatorOperand }),
      ts.robject({ between: comparatorBand }),
      ts.robject({ outside: comparatorBand }),
    ]),
  ),
);

/** A comparator slot that also accepts an expression resolving to a comparator. */
export type ExpressibleWorkflowValueComparator = Expressible<WorkflowValueComparator>;

export const expressibleValueComparatorSchema = asExpressibleSchema(
  'ExpressibleWorkflowValueComparator',
  valueComparatorSchema,
);

/**
 * A level's condition in record vocabulary — what an enter-kind transition
 * record carries as `alert.condition.*`, and what the admission ranking
 * derives its condition distance from. External variant: `comparator` for a
 * variant whose conditions are {@link ValueComparator}s (threshold),
 * `predicate` for authored predicate text.
 */
export type AlertLevelCondition = { comparator: ValueComparator } | { predicate: string };

/** An authored transition in its spelled-out form; `leave` `null` means "the negation of `enter`". */
export function normalizeAlertTransition<T>(transition: AlertStateTransition<T>): {
  enter: T;
  leave: T | null;
} {
  if (typeof transition === 'object' && transition !== null && 'enter' in transition) {
    return { enter: transition.enter, leave: transition.leave ?? null };
  }
  return { enter: transition, leave: null };
}

/** Also the shape of the identity variants' `remember`/`forget` horizons. */
export const alertPersistenceSchema: Schema<AlertPersistence> = ts.oneOf([
  ts.number({ minimum: 1, multipleOf: 1 }),
  workflowDurationSchema,
]);

/**
 * The `AlertStateDefinition<T>` schema for one variant's condition
 * vocabulary. `name` prefixes the generated definitions (each variant's
 * levels carry a different condition schema, so each instantiation is its
 * own document def).
 */
/**
 * The alert's admission ranking: an `order_by` clause naming the columns or
 * expressions to rank by. `{ all: {} }` is excluded: the ranking runs as a
 * window's `ORDER BY`, which has no `ALL` form.
 */
export type AlertOrderBy = Exclude<QueryOrderByClause, QueryOrderByAll>;

export const alertOrderBySchema = ts.exact<AlertOrderBy>()(
  workflowsDocument.def(
    'AlertOrderBy',
    ts.oneOf([queryOrderByExpressionSchema, queryOrderByValueSchema, queryOrderByNamesSchema]),
  ),
);

export function alertStateDefinitionSchema<T>(
  name: string,
  condition: Schema<T>,
): Schema<AuthoredAlertStateDefinition<T>> {
  const persistence = asExpressibleSchema(`${name}AlertPersistence`, alertPersistenceSchema);
  const directionalPersistence = ts.object(
    { up: persistence, down: persistence },
    { additionalProperties: false, minProperties: 1 },
  );
  const authoredPersistence = asExpressibleSchema(
    `${name}AlertFor`,
    ts.oneOf([alertPersistenceSchema, directionalPersistence]),
  );
  const transition: Schema<AlertStateTransition<T>> = workflowsDocument.def(
    `${name}AlertTransition`,
    ts.oneOf([
      condition,
      ts.object(
        { enter: condition, leave: condition },
        { required: ['enter'], additionalProperties: false },
      ),
    ]) as Schema<AlertStateTransition<T>>,
  );
  // `ts.exact` cannot compare a shape generic in `T`, so the builder asserts
  // the schema type the way the other generic defs here do.
  return workflowsDocument.def(
    `${name}AlertState`,
    ts.object(
      {
        for: authoredPersistence,
        levels: ts.object(
          { info: transition, warning: transition, critical: transition },
          { additionalProperties: false, minProperties: 1 },
        ),
        no_data: asExpressibleSchema(`${name}AlertNoData`, ts.string(['resolve', 'hold'])),
        limit: asExpressibleSchema(`${name}AlertLimit`, ts.number({ minimum: 1, multipleOf: 1 })),
        order_by: asExpressibleSchema(`${name}AlertOrderBy`, alertOrderBySchema),
        body: emitValueSchema,
        emit: authoredAlertEmitSchema,
      },
      { required: ['levels'], additionalProperties: false },
    ) as Schema<AuthoredAlertStateDefinition<T>>,
  );
}
