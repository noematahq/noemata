import { NodeKinds } from './node_kinds.ts';
import { QueryLeafNode } from './query_node_base.ts';
import type { ParseContext } from './parse_context.ts';
import type { SlotBinding, SlotType } from './query_template_slot.ts';

/** A slot's declaration index in its template and its declared types. */
export interface QuerySlot {
  readonly index: number;
  readonly types: SlotType;
}

declare const slotValueType: unique symbol;

/**
 * A typed slot in a prepared template body. Its owner is private metadata
 * that identifies the template instance that declared it. Walks treat the
 * node as a leaf, and a reader resolves its value against the enclosing
 * invocation of that template.
 */
export class QuerySlotNode<T extends SlotBinding = SlotBinding> extends QueryLeafNode<
  'slot',
  QuerySlot
> {
  declare readonly [slotValueType]: T;
  readonly #owner: object;

  constructor(owner: object, index: number, types: SlotType) {
    super('slot', { index, types });
    this.#owner = owner;
  }

  /** A slot takes a value from each invocation of its template. */
  static override closedBody(_body: unknown): boolean {
    return false;
  }

  /** A slot reads as its value in the enclosing invocation (see `NodeContext.read`). */
  protected static override readonly transparent = true;

  /** A slot. */
  static override ownKinds(_body: unknown): number {
    return NodeKinds.slot;
  }

  /** The body is data. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  /** `NodeContext.visit` reads a slot as its value, or passes it to `unbound`, so no handler takes it. */
  protected accept<R>(): R {
    throw new TypeError('A slot node reads as its value and has no visitor handler.');
  }

  /**
   * A slot holds no text, so a parse of a prepared body leaves it in place.
   * The parse reached the slot in a position it parses, so the argument of
   * the innermost entered invocation that declares the slot is parsed in
   * place (see `ParseContext.invocation`).
   */
  protected override parseIn(context: ParseContext): void {
    context.invocation?.reach(this);
  }

  /** The identity of the template instance that declared the slot. */
  get owner(): object {
    return this.#owner;
  }

  static is(value: unknown): value is QuerySlotNode {
    return value instanceof QuerySlotNode;
  }
}
