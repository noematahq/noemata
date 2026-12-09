import castArray from 'lodash-es/castArray.js';
import uniq from 'lodash-es/uniq.js';
import { combineLatest, distinctUntilChanged, map, NEVER, Observable, of, switchMap } from 'rxjs';
import type { Subscription } from 'rxjs';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { isQueryValueExpression } from '@noemata/sql/query_fragment.ts';
import {
  aliasedSelectItem,
  isQueryGroupingSetsClause,
  queryGroupingSetsEntries,
} from '@noemata/sql/structured_query.ts';
import { selectCoverage } from '@noemata/sql/select_coverage.ts';
import { isValueExpressionEqual } from '@noemata/sql/is_fragment_equal.ts';
import type { Table } from '@noemata/table/table.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import {
  taggedToQueryExpr,
  type TaggedQuery,
  type TaggedQueryTag,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExprDataTable } from '@noemata/frames-schema/blocks/nodes/expressions/data_table/data_table_schema.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { expectTable } from '../../../values/lift.ts';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';
import { holdOutputs } from '../../util/hold_outputs.ts';
import { combineLatestOrEmpty } from '../../util/combine_latest_or_empty.ts';
import { FrameRuntimeContext } from '../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import { ExpressionSlot } from '../../runtime/expressions/expression_slot.ts';
import { ExpressionSlotList } from '../../runtime/expressions/expression_slot_list.ts';
import { SwitchedOutput } from '../../runtime/expressions/switched_output.ts';
import { classifyFrom, type FromSource } from './data_table/from_source.ts';
import { toDataTableExpression } from './data_table/data_table_compiler.ts';
import {
  collectEmbeddedExpressions,
  type CollectedExpression,
  type Reconstruct,
} from './resolve/walk_embedded_expressions.ts';

/** Resolves the source table and query expressions used by `@expr/changes` and `@expr/baseline`. */

/** A resolved source emission: the table to annotate plus the resolved props. */
export interface ResolvedSeriesSource {
  table: Table;
  value: string;
  along: string | undefined;
  by: string[];
  /** The full props bag with embedded expressions resolved (detector knobs included). */
  options: Record<string, unknown>;
}

/** Syntactically a plain column identifier — resolvable without a query. */
const BARE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Marks a source that has not received an input. */
const UNSET: unique symbol = Symbol('unset');

/** The rebuild functions of the embedded expressions of a series expression's props. */
interface SeriesPlan {
  expressions: CollectedExpression[];
  rebuildProps: Reconstruct;
  rebuildTagged: { select: Reconstruct; groupBy: Reconstruct } | null;
}

/**
 * Resolves the source table and settings of a series expression
 * (`@expr/changes`, `@expr/baseline`). `output$` keeps its identity; {@link set}
 * with a new `from` or `props` rebuilds the source pipelines.
 *
 * - Every embedded expression of the props (and, for a structured tagged
 *   `from`, of its select / group_by) is evaluated in its own slot, which
 *   keeps its instance while the expression at its position is unchanged.
 * - The query identity (`value` / `along` / `by`, the merged tagged clauses,
 *   and whether a reference names a view table) decides which source
 *   pipeline runs. Only a change there re-executes the source; a knob-only
 *   emission re-annotates the current table.
 */
export class SeriesSource {
  readonly output$: SwitchedOutput<ResolvedSeriesSource>;
  private readonly env: ExpressionEnvironment;
  private readonly expression: string;
  private readonly embedded: ExpressionSlotList<unknown>;
  private from: unknown = UNSET;
  private props: object | null = null;
  private source: FromSource | null = null;
  private isViewTable$: Observable<boolean> = of(false);
  /** The slots of the source pipelines the `from` kind can route to; `null` when the kind has none. */
  private taggedSlot: ExpressionSlot<unknown> | null = null;
  private tableSlot: ExpressionSlot<unknown> | null = null;
  private wrapSlot: ExpressionSlot<unknown> | null = null;
  private viewSlot: ExpressionSlot<unknown> | null = null;
  /** The `@expr/data_table` of a `from` that is not a tagged query, kept while `from` is unchanged. */
  private table: ExprDataTable | null = null;
  /** The tagged body is raw SQL, so nothing can be merged into its select. */
  private rawTagged = false;
  /** The number of subscriptions to the current source stream. */
  private live = 0;
  /** The source pipeline the current subscription reads. */
  private picked: Observable<unknown> | null = null;

  constructor(env: ExpressionEnvironment, expression: string) {
    this.env = env;
    this.output$ = new SwitchedOutput<ResolvedSeriesSource>(env.owner);
    this.expression = expression;
    this.embedded = new ExpressionSlotList(env);
  }

  /**
   * Resolves the source of `from` with `props`.
   *
   * @throws ExpressionError when an embedded or source expression throws
   * while receiving its input.
   */
  set(from: unknown, props: object): void {
    if (from === this.from && props === this.props) {
      return;
    }
    // While subscribed, the embedded expressions and the picked source stay
    // subscribed across the rebuild, so an unchanged one is not torn down and
    // executed again.
    const held = this.live > 0 ? this.hold() : null;
    try {
      if (held !== null) {
        // Detached before the slots change, so the previous pipeline never
        // reads a new value with the previous props.
        this.output$.next(NEVER);
      }
      this.rebuild(from, props);
    } finally {
      held?.unsubscribe();
    }
  }

  dispose(): void {
    this.embedded.dispose();
    this.taggedSlot?.dispose();
    this.tableSlot?.dispose();
    this.wrapSlot?.dispose();
    this.viewSlot?.dispose();
    this.output$.complete();
  }

  private hold(): Subscription {
    const held = holdOutputs(this.embedded.outputs$);
    if (this.picked !== null) {
      held.add(holdOutputs([this.picked]));
    }
    return held;
  }

  private rebuild(from: unknown, props: object): void {
    const context = this.env.context;
    const expression = this.expression;
    const source = from === this.from && this.source !== null ? this.source : classifyFrom(from);

    // Lift every embedded expression out of the props and, for a structured
    // tagged `from`, out of its select / group_by, which the merge owns.
    const plan = seriesPlan(props, source);
    this.embedded.set(plan.expressions.map(({ expression: embedded }) => embedded));
    const resolved$ = combineLatestOrEmpty([...this.embedded.outputs$]).pipe(
      map((values) => ({
        ...validateSeriesProps(plan.rebuildProps(values) as Record<string, unknown>, expression),
        tagged: plan.rebuildTagged
          ? {
              select: plan.rebuildTagged.select(values),
              groupBy: plan.rebuildTagged.groupBy(values),
            }
          : null,
      })),
      abortableShareReplay(),
    );

    if (source !== this.source) {
      // Whether a string `from` names a view table; everything else resolves
      // as a table reference. The view arrives with the frame runtime.
      this.isViewTable$ =
        source.kind === 'reference' && context.has(FrameRuntimeContext)
          ? context.value$(FrameRuntimeContext).pipe(
              map((runtime) => runtime.frame.view.lowered.relations.has(source.name)),
              distinctUntilChanged(),
            )
          : of(false);
    }

    this.setSources(source, from, props, resolved$);
    this.source = source;
    this.from = from;
    this.props = props;

    const isViewTable$ = this.isViewTable$;
    const keyed$ = combineLatest([resolved$, isViewTable$]).pipe(
      map(([resolved, isViewTable]) => ({
        resolved,
        isViewTable,
        key: stringify([resolved.value, resolved.along, resolved.by, resolved.tagged, isViewTable]),
      })),
      distinctUntilChanged((previous, next) => previous.key === next.key),
    );
    const resolvedSource$ = keyed$.pipe(
      switchMap(({ resolved, isViewTable }) => {
        const target$ = this.pickSource(source.kind, isViewTable, resolved);
        this.picked = target$;
        // The inner stage pins `value` / `along` / `by` to the outer
        // identity, so a table is only read with the props that produced it.
        return target$.pipe(
          switchMap((table) =>
            resolved$.pipe(
              map((latest): ResolvedSeriesSource => ({
                table: expectTable(table),
                value: resolved.value,
                along: resolved.along,
                by: resolved.by,
                options: latest.options,
              })),
            ),
          ),
        );
      }),
    );
    this.output$.next(
      new Observable<ResolvedSeriesSource>((subscriber) => {
        this.live++;
        const subscription = resolvedSource$.subscribe(subscriber);
        return () => {
          this.live--;
          subscription.unsubscribe();
        };
      }),
    );
  }

  /**
   * Points the source slots at the pipelines `source` can route to. The
   * dynamic clauses are `@expr/raw` observables derived from `resolved$`,
   * which the query resolves like any other value expression. Only the slot
   * the output picks is subscribed.
   */
  private setSources(
    source: FromSource,
    from: unknown,
    props: object,
    resolved$: Observable<ResolvedProps>,
  ): void {
    // Distinct on the built clause: a knob-only props emission rebuilds an
    // identical select / group_by, and re-emitting it would re-execute the
    // query.
    const clause = (build: (resolved: ResolvedProps) => unknown): Expression =>
      asExpression(
        resolved$.pipe(
          map((resolved) => build(resolved)),
          distinctUntilChanged((previous, next) => stringify(previous) === stringify(next)),
        ),
      );

    if (source.kind === 'tagged_query') {
      this.table = null;
      this.release('tableSlot');
      this.release('wrapSlot');
      this.release('viewSlot');
      const tagged = structuredTaggedBody(source.query);
      this.rawTagged = tagged === null;
      if (tagged === null) {
        // A raw-SQL tagged body has no select to merge into; bare props read
        // its result columns directly, so only the computed case is barred,
        // when the resolved props are known.
        this.slot('taggedSlot').set(taggedToQueryExpr(source.query));
        return;
      }
      const patched = {
        ...tagged.body,
        select: clause(
          (resolved) =>
            mergeSeriesClauses(
              tagged.tag,
              resolved.tagged?.select,
              resolved.tagged?.groupBy,
              resolved,
            ).select,
        ),
        group_by: clause(
          (resolved) =>
            mergeSeriesClauses(
              tagged.tag,
              resolved.tagged?.select,
              resolved.tagged?.groupBy,
              resolved,
            ).group_by,
        ),
      };
      this.slot('taggedSlot').set(taggedToQueryExpr({ [tagged.tag]: patched } as TaggedQuery));
      return;
    }

    this.release('taggedSlot');
    this.rawTagged = false;
    const table =
      from === this.from && this.table !== null ? this.table : toDataTableExpression(from);
    this.table = table;
    this.slot('tableSlot').set(table);

    // A props bag of literal plain identifiers never routes to the wrap
    // path, so the common table-op case runs no query machinery.
    if (staticallyBare(props)) {
      this.release('wrapSlot');
    } else {
      this.slot('wrapSlot').set(
        expr('@expr/query', {
          from: table,
          select: clause((resolved) => [
            '*',
            ...computedTexts(resolved).map((text) => aliasedSelectItem(text, text)),
          ]),
        }),
      );
    }

    if (source.kind === 'reference') {
      this.slot('viewSlot').set(
        expr('@expr/timeseries_query', {
          from: source.name,
          select: clause(
            (resolved) =>
              mergeSeriesClauses('timeseries_query', undefined, undefined, resolved).select,
          ),
          group_by: clause(
            (resolved) =>
              mergeSeriesClauses('timeseries_query', undefined, undefined, resolved).group_by,
          ),
        }),
      );
    } else {
      this.release('viewSlot');
    }
  }

  private slot(name: SourceSlotName): ExpressionSlot<unknown> {
    return (this[name] ??= new ExpressionSlot(this.env));
  }

  private release(name: SourceSlotName): void {
    this[name]?.dispose();
    this[name] = null;
  }

  private pickSource(
    kind: FromSource['kind'],
    isViewTable: boolean,
    resolved: ResolvedProps,
  ): Observable<unknown> {
    const expression = this.expression;
    if (kind === 'tagged_query') {
      if (this.taggedSlot === null) {
        throw new Error(`${expression}: internal error — tagged source not compiled`);
      }
      if (this.rawTagged && computedTexts(resolved).length > 0) {
        throw new Error(
          `${expression}: \`from\` is a raw-SQL query, so a computed ` +
            `\`value\` / \`along\` / \`by\` cannot be added to its select — ` +
            `alias the expression as a column in the SQL instead`,
        );
      }
      return this.taggedSlot.output$;
    }
    if (kind === 'reference' && isViewTable) {
      if (this.viewSlot === null) {
        throw new Error(`${expression}: internal error — view source not compiled`);
      }
      return this.viewSlot.output$;
    }
    const bare = computedTexts(resolved).length === 0;
    const target = bare ? this.tableSlot : this.wrapSlot;
    if (target === null) {
      throw new Error(`${expression}: internal error — table source not compiled`);
    }
    return target.output$;
  }
}

type SourceSlotName = 'taggedSlot' | 'tableSlot' | 'wrapSlot' | 'viewSlot';

/** Collects the embedded expressions of `props` and, for a structured tagged `source`, of its clauses. */
function seriesPlan(props: object, source: FromSource): SeriesPlan {
  const expressions: CollectedExpression[] = [];
  const rebuildProps = collectEmbeddedExpressions(props, 'props', expressions);
  const taggedBody = source.kind === 'tagged_query' ? structuredTaggedBody(source.query) : null;
  const rebuildTagged = taggedBody
    ? {
        select: collectEmbeddedExpressions(taggedBody.body.select, 'from.select', expressions),
        groupBy: collectEmbeddedExpressions(taggedBody.body.group_by, 'from.group_by', expressions),
      }
    : null;
  return { expressions, rebuildProps, rebuildTagged };
}

interface ResolvedProps {
  value: string;
  along: string | undefined;
  by: string[];
  options: Record<string, unknown>;
  tagged: { select: unknown; groupBy: unknown } | null;
}

/**
 * Whether the authored props can only ever resolve to plain identifiers — all
 * of `value` / `along` / `by` are literal strings in identifier syntax. An
 * embedded expression could resolve to anything, so it counts as not bare.
 */
function staticallyBare(props: object): boolean {
  const bag = props as { value?: unknown; along?: unknown; by?: unknown };
  const texts = [bag.value, bag.along, ...(bag.by === undefined ? [] : castArray(bag.by))];
  return texts.every(
    (text) => text === undefined || (typeof text === 'string' && BARE_IDENTIFIER.test(text)),
  );
}

/** The prop texts that are SQL expressions rather than plain identifiers. */
function computedTexts(resolved: {
  value: string;
  along: string | undefined;
  by: string[];
}): string[] {
  return uniq(
    [
      resolved.value,
      ...(resolved.along !== undefined ? [resolved.along] : []),
      ...resolved.by,
    ].filter((text) => !BARE_IDENTIFIER.test(text)),
  );
}

/**
 * Validate the resolved props bag: `value` / `along` / `by` must have resolved
 * to SQL text — an expression that produced anything else is a config error
 * worth naming, not a silent no-op.
 */
function validateSeriesProps(
  bag: Record<string, unknown>,
  expression: string,
): Omit<ResolvedProps, 'tagged'> {
  const value = resolvedText(bag.value, 'value', expression);
  if (value === undefined) {
    throw new Error(`${expression}: \`value\` is required`);
  }
  const along = resolvedText(bag.along, 'along', expression);
  const by =
    bag.by === undefined
      ? []
      : castArray(bag.by).map((item, index) => {
          const text = resolvedText(item, `by[${index}]`, expression);
          if (text === undefined) {
            throw new Error(`${expression}: \`by[${index}]\` resolved to nothing`);
          }
          return text;
        });
  return { value, along, by: uniq(by), options: bag };
}

function resolvedText(value: unknown, name: string, expression: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      `${expression}: \`${name}\` must resolve to SQL text, got ${describeResolved(value)}`,
    );
  }
  return value;
}

function describeResolved(value: unknown): string {
  if (typeof value === 'string') {
    return 'an empty string';
  }
  return Array.isArray(value) ? 'an array' : typeof value;
}

/**
 * Narrow a resolved numeric knob, naming the knob on a mismatch. A literal is
 * schema-checked before it gets here; this is what catches an expression that
 * resolved to something else.
 */
export function resolvedNumberOption(
  value: unknown,
  name: string,
  expression: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${expression}: \`${name}\` must resolve to a number, got ${typeof value}`);
  }
  return value;
}

/**
 * The structured body of a tagged query, or `null` for a raw-SQL body
 * (`"SELECT …"` or `{ sql: … }`), which has no clauses to merge into.
 */
function structuredTaggedBody(tagged: TaggedQuery): {
  tag: TaggedQueryTag;
  body: Record<string, unknown>;
} | null {
  const { type, value } = fromExternalVariant(tagged);
  if (
    typeof value === 'string' ||
    (typeof value === 'object' && value !== null && 'sql' in value)
  ) {
    return null;
  }
  return { tag: type, body: value as unknown as Record<string, unknown> };
}

/**
 * Merge the series props into a query body's resolved `select` / `group_by`.
 *
 * A prop text the select already projects — as an item, an alias, an alias's
 * value, or (for a plain identifier) via `*` or a `group_by` dimension, which
 * the query builder auto-projects — is left alone; anything else is appended
 * as `<text> AS "<text>"`, so the node reads the column back by the authored
 * text.
 *
 * A bucketing body (`timeseries_query`, and the implicit view query built on
 * it) also appends the `by` / `along` dimensions to `group_by`; a
 * non-bucketing body only extends a `group_by` it already has, and only with
 * dimensions this merge itself appended — absent one, the query is row-level
 * and grouping it would change what the author wrote.
 */
export function mergeSeriesClauses(
  tag: TaggedQueryTag,
  authoredSelect: unknown,
  authoredGroupBy: unknown,
  resolved: { value: string; along: string | undefined; by: string[] },
): { select: unknown; group_by: unknown } {
  const texts = uniq([
    resolved.value,
    ...(resolved.along !== undefined ? [resolved.along] : []),
    ...resolved.by,
  ]);
  const dims = uniq([...(resolved.along !== undefined ? [resolved.along] : []), ...resolved.by]);

  const selectItems = authoredSelect === undefined ? undefined : castArray(authoredSelect);
  // A `{ grouping_sets: … }` clause is not a plain dimension list, so the
  // "add missing dims to group_by" pass below can't sensibly touch it — every
  // set would need its own append policy. Instead, treat every dimension in
  // any set as covered and leave the clause untouched.
  const groupingSets = isQueryGroupingSetsClause(authoredGroupBy) ? authoredGroupBy : undefined;
  const groupItems =
    groupingSets !== undefined
      ? queryGroupingSetsEntries(groupingSets).flatMap(([, dims]) => dims)
      : authoredGroupBy === undefined
        ? undefined
        : castArray(authoredGroupBy);
  const { covered, hasStar } = selectCoverage(selectItems ?? []);
  for (const dimension of groupItems ?? []) {
    if (isQueryValueExpression(dimension)) {
      covered.push(dimension);
    }
  }
  const isCovered = (text: string): boolean =>
    (hasStar && BARE_IDENTIFIER.test(text)) ||
    covered.some((expression) => isValueExpressionEqual(expression, text));

  const appended = texts.filter((text) => !isCovered(text));
  const bucketing = tag === 'timeseries_query';

  let select: unknown;
  if (appended.length === 0) {
    select = authoredSelect;
  } else {
    const base = selectItems ?? (bucketing ? [] : ['*']);
    select = [...base, ...appended.map(selectItemFor)];
  }

  const groupAppend = bucketing ? dims : dims.filter((dim) => appended.includes(dim));
  // The grouping-sets branch never appends: the author owns each set's
  // dimensions, and adding a mixed dimension to only one set would silently
  // change the discriminator.
  const groupBase =
    groupingSets !== undefined ? undefined : (groupItems ?? (bucketing ? [] : undefined));
  let groupBy: unknown = authoredGroupBy;
  if (groupBase !== undefined) {
    const missing = groupAppend.filter(
      (dim) =>
        !groupBase.some(
          (item) => isQueryValueExpression(item) && isValueExpressionEqual(item, dim),
        ),
    );
    const merged = [...groupBase, ...missing];
    groupBy = merged.length > 0 ? merged : undefined;
  }
  return { select, group_by: groupBy };
}

/**
 * A prop text as a select item. A plain identifier is projected verbatim — the
 * database names the column after it, and an explicit self-alias would
 * conflict with a view scalar of that name (the alias-shadow guard). A
 * computed text is aliased to itself, which pins the output name to the
 * authored text and cannot collide with a scalar, since a scalar name is a
 * plain identifier.
 */
function selectItemFor(text: string): unknown {
  return BARE_IDENTIFIER.test(text) ? text : aliasedSelectItem(text, text);
}
