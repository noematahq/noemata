import type { NodeContext } from '@noemata/sql/node_context.ts';
import { UTC } from '@noemata/sql/query_literals.ts';
import type { QueryMacroLowerings } from '@noemata/sql/query_catalogs.ts';
import {
  isQueryNode,
  macroName,
  q,
  type MacroName,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryMacro,
} from '@noemata/sql/query_node.ts';
import type { QueryTemplate, TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type {
  SlotBinding,
  SlotTypes,
  TemplateInput,
  TemplateSlots,
  TemplateValue,
} from '@noemata/sql/query_template_slot.ts';
import {
  ISO_TIMESTAMP_SHAPE,
  MILLISECOND_SCALE as MILLISECOND_SCALE_VALUE,
  SHA256_HEX_SHAPE,
} from './engine/clickhouse_macro_shapes.ts';
import { macroShapeExpansion } from './macro_shape_expansion.ts';
import { prepareRouteSegment } from './route_segment_template.ts';

/**
 * The ClickHouse expansion of each `QueryMacro` variant: a module template
 * whose slots are the macro's operands, by operand name.
 * @module
 */

/** Names of macros with ClickHouse expansions. View tables lower `measure` before rendering. */
type ExpandedMacroName = Exclude<MacroName, 'measure'>;

/**
 * A macro expansion prepared as a template at module load. Its slots hold the
 * macro's operands, which the printer and planner read through the context
 * returned by {@link enter}.
 */
export class MacroExpansion {
  /** The macro's name, the key of its operands in a macro body. */
  readonly #name: ExpandedMacroName;
  /** The template of the expansion, a constant of this module. */
  readonly template: QueryTemplate<SlotTypes, TemplateValue>;
  /** The operand names, in the order the template declares its slots. */
  readonly #operands: readonly string[];
  /** The template's prepared body, which reads as the expansion in the context of {@link enter}. */
  readonly body: QueryExpressionNode;

  /** Creates an expansion whose template slots hold the macro's operands. */
  constructor(name: ExpandedMacroName, template: QueryTemplate<SlotTypes, TemplateValue>) {
    const body = template.prepared;
    if (!isQueryNode(body)) {
      throw new TypeError(`The expansion of the ${name} macro is not a node.`);
    }
    this.#name = name;
    this.template = template;
    this.#operands = template.slotNames;
    // The template is of the expression position, so its body is an expression or a slot in its place.
    this.body = body as QueryExpressionNode;
  }

  /**
   * Returns the context for reading the prepared body as `macro`'s expansion.
   * The returned context binds the template slots to the macro's operands.
   */
  enter(macro: QueryMacro, context: NodeContext): NodeContext {
    return context.bind(this.template, this.arguments(macro));
  }

  /** The operands of `macro` as the slot values of {@link template}, in declaration order. */
  arguments(macro: QueryMacro): SlotBinding[] {
    // Each macro variant has its own operand shape, which a union cannot express.
    return this.#arguments((macro as Partial<Record<ExpandedMacroName, object>>)[this.#name]!);
  }

  /** Builds the expansion from `operands`, with each new node built by `build`. */
  lower(operands: object, build: QueryBuilder): QueryExpressionNode {
    return this.template.builtRoot(this.#arguments(operands), build) as QueryExpressionNode;
  }

  /** The slot values of `operands`, in the template's declaration order. */
  #arguments(operands: object): SlotBinding[] {
    const values = operands as Readonly<Record<string, SlotBinding>>;
    const names = this.#operands;
    const args: SlotBinding[] = [];
    for (const name of names) {
      args.push(values[name]);
    }
    return args;
  }
}

/** The expansion of the macro `name`: a template over slots named as the macro's operands. */
function expansion<const S extends SlotTypes>(
  name: ExpandedMacroName,
  types: S,
  build: (
    slots: TemplateSlots<S>,
    tq: TemplateQueryFactories,
  ) => TemplateInput<QueryExpressionNode>,
): MacroExpansion {
  return new MacroExpansion(
    name,
    q.template(types, build) as QueryTemplate<SlotTypes, TemplateValue>,
  );
}

const MILLISECOND_SCALE = q.cached.number(MILLISECOND_SCALE_VALUE);

/** The ClickHouse expansion of each macro, by macro name. */
const CLICKHOUSE_MACRO_EXPANSIONS: Readonly<Record<ExpandedMacroName, MacroExpansion>> = {
  time_bucket: expansion(
    'time_bucket',
    { source: 'expression', interval: 'interval_literal', timezone: 'expression' },
    ({ source, interval, timezone }, tq) =>
      tq.call('toDateTime64', [
        tq.call('toStartOfInterval', [source, interval, timezone]),
        MILLISECOND_SCALE,
        timezone,
      ]),
  ),
  timerange: expansion(
    'timerange',
    { source: 'expression', start: 'expression', end: 'expression' },
    ({ source, start, end }, tq) =>
      tq.binary(
        tq.binary(
          source,
          { greater_than_or_equal: {} },
          tq.call('fromUnixTimestamp64Milli', [start]),
        ),
        { and: {} },
        tq.binary(source, { less_than: {} }, tq.call('fromUnixTimestamp64Milli', [end])),
      ),
  ),
  timestamp: expansion(
    'timestamp',
    { source: 'expression', timezone: 'expression' },
    ({ source, timezone }, tq) => tq.call('toDateTime64', [source, MILLISECOND_SCALE, timezone]),
  ),
  time_interval: expansion('time_interval', { interval: 'expression' }, ({ interval }) => interval),
  epoch_millis: expansion('epoch_millis', { source: 'expression' }, ({ source }, tq) =>
    tq.call('toUnixTimestamp64Milli', [tq.call('toDateTime64', [source, MILLISECOND_SCALE, UTC])]),
  ),
  from_epoch_millis: expansion('from_epoch_millis', { source: 'expression' }, ({ source }, tq) =>
    tq.call('fromUnixTimestamp64Milli', [source, UTC]),
  ),
  // The in-memory planner recognizes the next three expansions by their
  // shapes, which `engine/clickhouse_macro_shapes.ts` describes.
  iso_timestamp: expansion('iso_timestamp', { source: 'expression' }, (operands, tq) =>
    macroShapeExpansion(ISO_TIMESTAMP_SHAPE, operands, tq),
  ),
  sha256_hex: expansion('sha256_hex', { source: 'expression' }, (operands, tq) =>
    macroShapeExpansion(SHA256_HEX_SHAPE, operands, tq),
  ),
  encode_route_segment: new MacroExpansion(
    'encode_route_segment',
    prepareRouteSegment() as QueryTemplate<SlotTypes, TemplateValue>,
  ),
  list: expansion('list', { elements: { list: 'expression' } }, ({ elements }, tq) =>
    tq.call('array', [elements]),
  ),
  list_concat: expansion('list_concat', { lists: { list: 'expression' } }, ({ lists }, tq) =>
    tq.call('arrayConcat', [lists]),
  ),
  list_slice: expansion(
    'list_slice',
    { source: 'expression', offset: 'number' },
    ({ source, offset }, tq) => tq.call('arraySlice', [source, offset]),
  ),
};

/**
 * The expansion of `macro`. Throws for a `measure`, which the view table that
 * declares it lowers before it renders.
 */
export function macroExpansion(macro: QueryMacro): MacroExpansion {
  const name = macroName(macro);
  if (name === 'measure') {
    throw new Error('A measure must be lowered before it renders.');
  }
  return CLICKHOUSE_MACRO_EXPANSIONS[name];
}

/** {@link MacroExpansion.lower} of the macro `name` as a lowering from the macro's operands. */
function lowering(
  name: ExpandedMacroName,
): (operands: object, build: QueryBuilder) => QueryExpressionNode {
  const expanded = CLICKHOUSE_MACRO_EXPANSIONS[name];
  return (operands, build) => expanded.lower(operands, build);
}

/** The ClickHouse expression each macro stands for, by macro name, for `QueryMacroNode.lower`. */
export const CLICKHOUSE_MACROS: QueryMacroLowerings = {
  time_bucket: lowering('time_bucket'),
  timerange: lowering('timerange'),
  timestamp: lowering('timestamp'),
  time_interval: lowering('time_interval'),
  epoch_millis: lowering('epoch_millis'),
  from_epoch_millis: lowering('from_epoch_millis'),
  iso_timestamp: lowering('iso_timestamp'),
  sha256_hex: lowering('sha256_hex'),
  encode_route_segment: lowering('encode_route_segment'),
  list: lowering('list'),
  list_concat: lowering('list_concat'),
  list_slice: lowering('list_slice'),
};
