import type { InternedHolder, InternedMark } from '../interned_mark.ts';
import { NodeContext } from '../node_context.ts';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import type { QueryLevelNode, QueryNode } from '../query_node.ts';
import { QuerySlotNode } from '../query_slot_node.ts';
import type { QueryTemplate } from '../query_template.ts';
import type { SlotTypes, TemplateValue } from '../query_template_slot.ts';
import { mapNestedLevels } from './levels.ts';

/**
 * A nested level of a template's prepared body, at a position the level
 * mapper (`mapNestedLevels`) reaches: a `FROM` relation, a join side, a CTE
 * body or a set-operation arm.
 */
export interface LevelPosition {
  /** The level as the template's prepared body holds it. */
  readonly level: QueryLevelNode;
  /** The index of the level slot that stands for the level in its enclosing level. */
  readonly slot: number;
  /** The level with a level slot in place of each level nested in it. */
  readonly body: QueryLevelNode;
  /** The positions of the levels nested in this one, in the mapper's order. */
  readonly children: readonly LevelPosition[];
  /** The names that the `WITH` clauses between the enclosing level and this one bind. */
  readonly names: ReadonlySet<string>;
  /** The index of the template's slot that holds the level's context, or `null` for a context in the body. */
  readonly context: number | null;
  /** Whether the level is a set-operation arm, which compiles isolated from the other arms. */
  readonly arm: boolean;
  /**
   * The template whose prepared body is {@link body} (`QueryTemplate.levelPart`
   * of the level template): a compiled level is an invocation of it, which
   * composes over the fragment of this body.
   */
  readonly template: QueryTemplate<SlotTypes, TemplateValue>;
}

/** A {@link LevelPosition} as a preparation finds it, before the level template exists. */
export type PreparedPosition = Omit<LevelPosition, 'children' | 'template'> & {
  readonly children: readonly PreparedPosition[];
};

/**
 * The nested levels of a template's prepared body, prepared once with the
 * template: a level template that declares the template's slots and a level
 * slot per position, the body with a level slot in place of each level the
 * root holds, and the positions. A compile of an invocation of the template
 * returns one invocation of the level template with the compiled levels as
 * the level slots' values, instead of rebuilding the path to each level.
 */
export class TemplateLevels implements InternedHolder {
  /** The template's own prepared body. */
  readonly source: QueryNode;
  /** The level template: the template's slots, then a level slot per position. */
  readonly template: QueryTemplate<SlotTypes, TemplateValue>;
  /** The prepared body with a level slot in place of each level its root holds. */
  readonly body: QueryLevelNode;
  /** The positions of the levels the root holds, in the mapper's order. */
  readonly levels: readonly LevelPosition[];
  /** The index of the template's slot that holds the root's context, or `null` for a context in the body. */
  readonly context: number | null;
  /** The number of the level template's slots. */
  readonly arity: number;

  constructor(
    source: QueryNode,
    template: QueryTemplate<SlotTypes, TemplateValue>,
    prepared: PreparedLevels,
  ) {
    this.source = source;
    this.template = template;
    this.body = prepared.body;
    this.levels = withTemplates(prepared.levels, template);
    this.context = prepared.context;
    this.arity = prepared.arity;
  }

  /** Passes the level template, the bodies and the level of each position to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.source);
    this.template.markInterned(mark);
    mark.node(this.body);
    markPositions(this.levels, mark);
  }
}

/** Passes the level, the body and the template of each of `positions` and of the positions nested in them to `mark`. */
function markPositions(positions: readonly LevelPosition[], mark: InternedMark): void {
  for (const position of positions) {
    mark.node(position.level);
    mark.node(position.body);
    position.template.markInterned(mark);
    markPositions(position.children, mark);
  }
}

/** `positions` with the template of each body, a `levelPart` of `template`. */
function withTemplates(
  positions: readonly PreparedPosition[],
  template: QueryTemplate<SlotTypes, TemplateValue>,
): LevelPosition[] {
  return positions.map((position) => ({
    ...position,
    children: withTemplates(position.children, template),
    template: template.levelPart(position.body),
  }));
}

/** What {@link prepareLevels} finds in a prepared body. */
export interface PreparedLevels {
  readonly body: QueryLevelNode;
  readonly levels: readonly PreparedPosition[];
  readonly context: number | null;
  /** The level slots, in index order after the template's own slots. */
  readonly slots: readonly QuerySlotNode[];
  readonly arity: number;
}

/**
 * The level positions of `body`, a template's prepared body whose slots
 * `owner` owns and number `declared`; `null` when the root holds no nested
 * level, or holds one the positions cannot stand for: a level inside a
 * nested invocation, or under a `WITH` entry whose name is a slot. The level
 * slots are slots of `owner` numbered after the template's own.
 */
export function prepareLevels(
  body: QueryNode,
  owner: object,
  declared: number,
): PreparedLevels | null {
  if (body.kind !== 'select' && body.kind !== 'set_operation') {
    return null;
  }
  const preparation = new LevelPreparation(owner, declared);
  const root = preparation.map(body as QueryLevelNode);
  if (root === null || preparation.slots.length === 0) {
    return null;
  }
  return {
    body: root.body,
    levels: root.children,
    context: contextSlot(body as QueryLevelNode, owner),
    slots: preparation.slots,
    arity: declared + preparation.slots.length,
  };
}

/** The index of the slot of `owner` that holds `level`'s context, or `null`. */
function contextSlot(level: QueryLevelNode, owner: object): number | null {
  const { context } = level.body;
  return QuerySlotNode.is(context) && context.owner === owner ? context.body.index : null;
}

/** One preparation of a body's level positions. */
class LevelPreparation {
  readonly slots: QuerySlotNode[] = [];
  readonly #owner: object;
  readonly #declared: number;
  /** Whether a level sits where a position cannot stand for it. */
  #failed = false;

  constructor(owner: object, declared: number) {
    this.#owner = owner;
    this.#declared = declared;
  }

  /** `level` with a level slot in place of each level nested in it, and their positions; `null` on failure. */
  map(level: QueryLevelNode): { body: QueryLevelNode; children: PreparedPosition[] } | null {
    const children: PreparedPosition[] = [];
    const body = mapNestedLevels(
      level,
      (nested, names, environment, arm) =>
        this.#position(nested, names, environment, arm, children),
      NO_NAMES,
      NodeContext.empty,
    );
    return this.#failed ? null : { body, children };
  }

  #position(
    nested: QueryLevelNode,
    names: ReadonlySet<string>,
    environment: NodeContext,
    arm: boolean,
    into: PreparedPosition[],
  ): QueryLevelNode {
    // A level read in a nested invocation holds that invocation's slots, which a level slot's value cannot read.
    if (!environment.isEmpty || QueryInvocationNode.is(nested)) {
      this.#failed = true;
      return nested;
    }
    for (const name of names) {
      // `withEntryNamesIn` reads a `WITH` name a slot stands for as the slot's body, not a string.
      if (typeof name !== 'string') {
        this.#failed = true;
        return nested;
      }
    }
    const slot = new QuerySlotNode(this.#owner, this.#declared + this.slots.length, 'statement');
    this.slots.push(slot);
    const mapped = this.map(nested);
    if (mapped === null) {
      return nested;
    }
    into.push({
      level: nested,
      slot: slot.body.index,
      body: mapped.body,
      children: mapped.children,
      names,
      context: contextSlot(nested, this.#owner),
      arm,
    });
    // The slot stands for the level in its position; the compile binds it to the compiled level.
    return slot as QueryNode as QueryLevelNode;
  }
}

const NO_NAMES: ReadonlySet<string> = new Set();
