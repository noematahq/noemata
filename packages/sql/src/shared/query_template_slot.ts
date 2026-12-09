import type {
  QueryExpressionNode,
  QueryNode,
  QueryLiteral,
  QueryLiteralNode,
  QueryQueryExpressionNode,
  QueryRelationNode,
  QuerySelectListItemNode,
  QuerySortItemNode,
  QueryGroupingElementNode,
  QueryParamNode,
  QueryPlaceholderNode,
  QuerySyntaxNode,
  QueryNativeNode,
  QueryRenderContext,
} from './query_node.ts';
import {
  isQueryExpressionKind,
  QueryQualifiedIdentifierNode,
  QueryUnqualifiedIdentifierNode,
  soleKey,
} from './query_node.ts';
import { invocationRootShape, QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { QueryTemplateError } from './query_template_error.ts';
import type { QuerySyntaxPosition } from './query_syntax.ts';

type PositionedNodes = {
  expression: QueryExpressionNode;
  statement: QueryQueryExpressionNode;
  relation: QueryRelationNode;
  select_item: QuerySelectListItemNode;
  sort: QuerySortItemNode;
  grouping_element: QueryGroupingElementNode;
};
type LiteralKind = QueryLiteral extends infer L ? (L extends unknown ? keyof L : never) : never;
/** The identifier classes, which share the kind `identifier`. */
type IdentifierNodes = {
  unqualified_identifier: QueryUnqualifiedIdentifierNode;
  qualified_identifier: QueryQualifiedIdentifierNode;
};
type Nodes = Omit<
  {
    [K in QueryNode['kind']]: Extract<QueryNode, { kind: K }>;
  },
  keyof PositionedNodes | 'slot' | 'node_list'
> &
  PositionedNodes &
  IdentifierNodes & {
    [K in LiteralKind]: QueryLiteralNode<Extract<QueryLiteral, Record<K, unknown>>>;
  };
export type TemplateNodeKind = keyof Nodes;
export type TemplateNodeTypes = TemplateNodeKind | readonly TemplateNodeKind[];
/**
 * A slot that fills the `context` of a select or set operation in the template
 * body. Binding `undefined` leaves the level without its own context.
 */
export type ContextSlotType = 'context';
/**
 * A slot that fills an optional field of a node, such as a select's `where`,
 * `group_by` clause, or `FETCH` count, or with `{ list }` an optional list
 * field, such as a select's `order_by`. Binding `undefined` leaves the field
 * out; an object field, such as `fetch`, whose fields are all left out is
 * left out as well.
 */
export type OptionalSlotType = {
  readonly optional: TemplateNodeTypes | { readonly list: TemplateNodeTypes };
};
export type SlotType =
  TemplateNodeTypes | { readonly list: TemplateNodeTypes } | OptionalSlotType | ContextSlotType;
export type SlotTypes = Readonly<Record<string, SlotType>>;
type Kinds<T> = T extends readonly unknown[] ? T[number] : T;
/** The value a {@link ContextSlotType} slot binds. */
export type ContextSlotValue = QueryRenderContext | undefined;
/**
 * The node types of the template kinds `K`. The lookup indexes {@link Nodes}
 * with its own keys only: a lookup with a generic kind resolves, as an
 * assignment target, to the intersection of every node type.
 */
type KindNodes<K> = { [P in keyof Nodes]: P extends K ? Nodes[P] : never }[keyof Nodes];
export type SlotValue<T> = T extends ContextSlotType
  ? ContextSlotValue
  : T extends { readonly optional: infer E }
    ? BoundValue<E> | undefined
    : BoundValue<T>;
/** The value of a template body of a node or list position. */
export type PositionValue<T> = T extends { readonly list: infer E }
  ? readonly KindNodes<Kinds<E>>[]
  : KindNodes<Kinds<T>>;
/** The value a slot of a node or list type binds: a list slot binds an array or a list node. */
type BoundValue<T> = T extends { readonly list: infer E }
  ? ListValue<KindNodes<Kinds<E>>>
  : KindNodes<Kinds<T>>;
/** A list of nodes `E`, which a list slot binds: an array, or a {@link QueryListNode}. */
export type ListValue<E> = readonly E[] | QueryListNode<Extract<E, QueryNode>>;
export type TemplateValue = QueryNode | readonly QueryNode[];
/** What a slot binds: syntax, or a level context. */
export type SlotBinding = TemplateValue | ContextSlotValue;
export type TemplateValues<S extends SlotTypes> = { readonly [K in keyof S]: SlotValue<S[K]> };
export type TemplateSlots<S extends SlotTypes> = {
  readonly [K in keyof S]: QuerySlotNode<SlotValue<S[K]>>;
};
export type TemplateArguments<S extends SlotTypes> = {
  readonly [K in keyof S]: S[K] extends ContextSlotType
    ? ContextSlotValue | QuerySlotNode<ContextSlotValue>
    : TemplateInput<SlotValue<S[K]>>;
};

type SlotInputValue<T> = Extract<
  T extends readonly (infer E)[] ? ListValue<E> : NonNullable<T>,
  TemplateValue
>;

/** Syntax accepted only during preparation; regular query nodes cannot contain slots. */
export type TemplateInput<T> =
  | ([SlotInputValue<T>] extends [never]
      ? never
      : // An optional field also accepts an optional slot.
        QuerySlotNode<SlotInputValue<T>> | QuerySlotNode<SlotInputValue<T> | Extract<T, undefined>>)
  | (T extends QueryParamNode | QueryPlaceholderNode | QuerySyntaxNode | QueryNativeNode
      ? T
      : T extends readonly (infer E)[]
        ? readonly (
            TemplateInput<E> | ([E] extends [QueryNode] ? QuerySlotNode<ListValue<E>> : never)
          )[]
        : T extends object
          ? {
              readonly [K in keyof T]: K extends 'context'
                ? T[K] | QuerySlotNode<ContextSlotValue>
                : undefined extends T[K]
                  ? TemplateInput<T[K]> | OptionalObjectInput<T[K]>
                  : TemplateInput<T[K]>;
            }
          : T);

/**
 * An optional field that holds an object other than a node, such as a
 * select's `fetch`, with an optional slot in a field: substitution leaves out
 * an object whose fields are all left out. `never` for another field.
 */
type OptionalObjectInput<T> =
  NonNullable<T> extends QueryNode | readonly unknown[] | string | number | boolean
    ? never
    : {
        readonly [K in keyof NonNullable<T>]:
          | TemplateInput<NonNullable<T>[K]>
          | QuerySlotNode<SlotInputValue<NonNullable<T>[K]> | undefined>;
      };

export function createTemplateSlots<S extends SlotTypes>(
  types: S,
  owner: object,
): TemplateSlots<S> {
  // The value type of a slot node is a phantom; `never` relates to the value type of each slot.
  const slots: Readonly<Record<string, QuerySlotNode<never>>> = Object.fromEntries(
    Object.entries(types).map(([name, type], index) => [
      name,
      new QuerySlotNode<never>(owner, index, type),
    ]),
  );
  return slots as TemplateSlots<S>;
}

export function copySlotTypes<S extends SlotTypes>(types: S): S {
  return Object.fromEntries(
    Object.entries(types).map(([name, type]) => [
      name,
      typeof type === 'string'
        ? type
        : 'list' in type
          ? { list: copyKinds(type.list) }
          : 'optional' in type
            ? {
                optional:
                  typeof type.optional === 'object' && 'list' in type.optional
                    ? { list: copyKinds(type.optional.list) }
                    : copyKinds(type.optional),
              }
            : [...type],
    ]),
  ) as S;
}
function copyKinds(types: TemplateNodeTypes): TemplateNodeTypes {
  return typeof types === 'string' ? types : [...types];
}
function isContext(type: SlotType): type is ContextSlotType {
  return type === 'context';
}
function kinds(types: TemplateNodeTypes): readonly TemplateNodeKind[] {
  return typeof types === 'string' ? [types] : types;
}
function isList(type: SlotType): type is { readonly list: TemplateNodeTypes } {
  return typeof type === 'object' && 'list' in type;
}
/** Whether `type` declares an {@link OptionalSlotType} slot. */
export function isOptionalSlotType(type: SlotType): type is OptionalSlotType {
  return typeof type === 'object' && 'optional' in type;
}
/** The type of the value an optional slot of `type` binds when it is not `undefined`, else `type`. */
function presentType(type: Exclude<SlotType, ContextSlotType>): Exclude<SlotType, ContextSlotType> {
  return isOptionalSlotType(type) ? type.optional : type;
}
/** Whether a slot of `type` binds a list when it binds a value. */
function bindsList(type: Exclude<SlotType, ContextSlotType>): boolean {
  return isList(presentType(type));
}
/** The node kinds a list, optional, or node slot of `type` accepts. */
function nodeTypes(type: Exclude<SlotType, ContextSlotType>): TemplateNodeTypes {
  const present = presentType(type);
  return isList(present) ? present.list : (present as TemplateNodeTypes);
}

export function acceptsTemplateValue(type: SlotType, value: unknown, allowSlots = false): boolean {
  if (QuerySlotNode.is(value)) {
    const supplied = value.body.types;
    if (isContext(type) || isContext(supplied)) {
      return allowSlots && isContext(type) && isContext(supplied);
    }
    // An optional slot accepts a slot that is optional or required; a required slot only a required one.
    return (
      allowSlots &&
      bindsList(type) === bindsList(supplied) &&
      (isOptionalSlotType(type) || !isOptionalSlotType(supplied)) &&
      kinds(nodeTypes(supplied)).every((kind) =>
        kinds(nodeTypes(type)).some((accepted) => acceptsKind(accepted, kind)),
      )
    );
  }
  if (isContext(type)) {
    return isContextSlotValue(value);
  }
  if (isOptionalSlotType(type)) {
    return value === undefined || acceptsTemplateValue(type.optional, value, allowSlots);
  }
  if (isList(type)) {
    const elements = QueryListNode.elementsOf(value);
    return (
      elements !== undefined &&
      elements.every((item) =>
        allowSlots && QuerySlotNode.is(item) && isList(item.body.types)
          ? acceptsTemplateValue(type, item, true)
          : acceptsTemplateValue(type.list, item, allowSlots),
      )
    );
  }
  if (QueryInvocationNode.is(value)) {
    // Validate the invocation by the kind of its bound root.
    return acceptsTemplateValue(type, invocationRootShape(value), allowSlots);
  }
  if (value === null || typeof value !== 'object' || !('kind' in value) || !('body' in value)) {
    return false;
  }
  const kind = valueKind(value);
  return (
    typeof kind === 'string' &&
    (typeof type === 'string'
      ? acceptsKind(type, kind)
      : type.some((accepted) => acceptsKind(accepted, kind)))
  );
}
/**
 * The template kind of a node: the variant of a literal, the class of an
 * identifier, `syntax:` and the position of a syntax leaf, and the node kind
 * otherwise.
 */
function valueKind(value: { kind: unknown; body: unknown }): unknown {
  if (value.kind === 'syntax') {
    return `syntax:${(value as QuerySyntaxNode).body.syntax.position}`;
  }
  if (value.kind === 'literal' && value.body !== null && typeof value.body === 'object') {
    return soleKey(value.body);
  }
  if (QueryUnqualifiedIdentifierNode.is(value)) {
    return 'unqualified_identifier';
  }
  if (QueryQualifiedIdentifierNode.is(value)) {
    return 'qualified_identifier';
  }
  return value.kind;
}
/** Whether `value` is what a {@link ContextSlotType} slot binds. */
export function isContextSlotValue(value: unknown): value is ContextSlotValue {
  return value === undefined || isRenderContext(value);
}
/** A plain context object: not syntax, which carries `kind` and `body`. */
function isRenderContext(value: unknown): value is QueryRenderContext {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !('kind' in value && 'body' in value)
  );
}
/** The slot kinds that accept a syntax leaf of each position. */
const SYNTAX_SLOTS: Readonly<Record<QuerySyntaxPosition, readonly TemplateNodeKind[]>> = {
  expression: ['expression', 'grouping_element'],
  relation: ['relation'],
  from_clause: ['relation'],
  statement: ['relation'],
  select_item: ['select_item'],
  sort_item: ['sort'],
  grouping_element: ['grouping_element'],
  name: ['expression', 'relation', 'grouping_element'],
};

function acceptsKind(accepted: TemplateNodeKind, kind: string): boolean {
  if (accepted === kind) {
    return true;
  }
  if (kind.startsWith('syntax:')) {
    // A `syntax` slot takes a leaf of any position.
    return (
      accepted === 'syntax' ||
      SYNTAX_SLOTS[kind.slice('syntax:'.length) as QuerySyntaxPosition].includes(accepted)
    );
  }
  if (kind === 'unqualified_identifier' || kind === 'qualified_identifier') {
    // Each identifier class is accepted wherever an identifier is.
    return acceptsKind(accepted, 'identifier');
  }
  if (accepted === 'literal') {
    return ['number', 'string', 'bool', 'null'].includes(kind);
  }
  if (accepted === 'expression') {
    return ['number', 'string', 'bool', 'null'].includes(kind) || isQueryExpressionKind(kind);
  }
  if (accepted === 'statement') {
    return ['select', 'values', 'set_operation'].includes(kind);
  }
  if (accepted === 'relation') {
    return [
      'identifier',
      'table_function',
      'select',
      'values',
      'set_operation',
      'join',
      'aliased_relation',
      'statement',
    ].includes(kind);
  }
  if (accepted === 'select_item') {
    return ['select_item', 'aliased_select_item', 'select_star'].includes(kind);
  }
  if (accepted === 'grouping_element') {
    return ['grouping_sets', 'rollup', 'cube'].includes(kind) || acceptsKind('expression', kind);
  }
  return false;
}

/** Prepares argument order and validation once for a template definition. */
export function prepareTemplateArguments(
  types: SlotTypes,
): (values: Readonly<Record<string, unknown>>, allowSlots: boolean) => readonly unknown[] {
  const entries = Object.entries(types);
  return (values, allowSlots) => {
    if (Object.keys(values).length !== entries.length) {
      throw new QueryTemplateError('Bind exactly the declared template slots.');
    }
    const args = new Array<unknown>(entries.length);
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!;
      const name = entry[0];
      if (!Object.hasOwn(values, name)) {
        throw new QueryTemplateError('Bind exactly the declared template slots.');
      }
      const value = values[name];
      if (!acceptsTemplateValue(entry[1], value, allowSlots)) {
        throw new QueryTemplateError(`Invalid value for slot "${name}".`);
      }
      args[index] = value;
    }
    return args;
  };
}
