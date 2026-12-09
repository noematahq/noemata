import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import {
  probed,
  QueryMeasureNode,
  queryNodeClass,
  type MakeNode,
  type QueryNode,
} from './query_node.ts';
import { QueryNodeBase, type QueryNodeClass } from './query_node_base.ts';
import { QuerySyntax } from './query_syntax.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { isOptionalSlotType, type SlotBinding } from './query_template_slot.ts';
import type { NodeContext } from './node_context.ts';

/**
 * `value` with each slot that an invocation entered in `environment`
 * declares replaced by its value, read in the environment outside that
 * invocation. Only nodes on a path to such a slot are new; fixed branches
 * keep their identity. A list slot in a list splices its value into the
 * list, and a slot bound to `undefined` leaves its field out, as well as an
 * object field whose fields are all left out. A list slot bound to a list
 * node splices its elements, and fills a field or a node body with the
 * array of its elements. A native node that holds such a slot becomes its
 * substituted inner node. A nested invocation keeps its template and
 * prepared body and gets its arguments substituted; a list node argument
 * stays a list node, and is the same node when no element changes. The
 * result is kept nowhere.
 */
export function substituteSlots(value: unknown, environment: NodeContext): unknown {
  return substitute(value, environment, true, probed);
}

/**
 * {@link substituteSlots}, with each new node built by `make`, the generic
 * constructor of a table's builders (`node`): with the cached builders, a
 * new node whose body holds only interned nodes is the one interned node of
 * that body.
 */
export function substituteSlotsWith(
  value: unknown,
  environment: NodeContext,
  make: MakeNode,
): unknown {
  return substitute(value, environment, true, make);
}

/**
 * {@link substituteSlots} for the slots in `value` and in its arrays and
 * fields, without entering the other nodes it reaches: a node body with its
 * own slots replaced, whose other children still hold the prepared body's
 * nodes. A slot value that holds a slot of an outer invocation is
 * substituted in full.
 */
export function substituteFieldSlots(value: unknown, environment: NodeContext): unknown {
  return substitute(value, environment, false, probed);
}

/**
 * `deep` tells whether the walk enters nodes other than slots; `make` builds
 * each new node.
 */
function substitute(
  value: unknown,
  environment: NodeContext,
  deep: boolean,
  make: MakeNode,
): unknown {
  if (value instanceof QueryNodeBase) {
    return substituteNode(value, environment, deep, make);
  }
  if (Array.isArray(value)) {
    return substituteList(value, environment, deep, make);
  }
  if (value === null || typeof value !== 'object' || value instanceof QuerySyntax) {
    return value;
  }
  return substituteFields(value, environment, deep, make);
}

function substituteNode(
  node: QueryNodeBase<string, unknown>,
  environment: NodeContext,
  deep: boolean,
  make: MakeNode,
): unknown {
  if (!node.holdsSlot) {
    return node;
  }
  if (QuerySlotNode.is(node)) {
    const resolved = environment.resolve(node);
    return resolved === undefined
      ? node
      : substitute(resolved.value, resolved.environment, true, make);
  }
  if (!deep) {
    return node;
  }
  if (QueryInvocationNode.is(node)) {
    const args = node.arguments;
    let next: SlotBinding[] | undefined;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      const value = substitute(arg, environment, true, make) as SlotBinding;
      if (value !== arg) {
        next ??= args.slice();
        next[index] = value;
      }
    }
    return next === undefined
      ? node
      : new QueryInvocationNode({
          template: node.template,
          prepared: node.prepared,
          arguments: next,
        });
  }
  if (node.kind === 'native') {
    return substitute((node.body as { node: unknown }).node, environment, true, make);
  }
  const body = placed(node.body, substitute(node.body, environment, true, make));
  if (body === node.body) {
    return node;
  }
  if (body === undefined) {
    throw new QueryTemplateError('Optional slots left out every field of a node.');
  }
  // Each node class takes its body and provides the hooks of cached construction.
  return make(queryNodeClass(node.kind, node.body) as QueryNodeClass<QueryNode, unknown>, body);
}

function substituteList(
  list: readonly unknown[],
  environment: NodeContext,
  deep: boolean,
  make: MakeNode,
): unknown {
  let result: unknown[] | undefined;
  for (let index = 0; index < list.length; index++) {
    const element: unknown = list[index];
    const next = substitute(element, environment, deep, make);
    if (result === undefined) {
      if (next === element) {
        continue;
      }
      result = list.slice(0, index);
    }
    const elements =
      QuerySlotNode.is(element) && isListSlot(element) ? QueryListNode.elementsOf(next) : undefined;
    if (elements === undefined) {
      result.push(next);
    } else {
      for (const item of elements) {
        result.push(item);
      }
    }
  }
  return result ?? list;
}

function substituteFields(
  value: object,
  environment: NodeContext,
  deep: boolean,
  make: MakeNode,
): unknown {
  let result: Record<string, unknown> | undefined;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }
    const child: unknown = (value as Record<string, unknown>)[key];
    const next = placed(child, substitute(child, environment, deep, make));
    if (next === child) {
      continue;
    }
    result ??= { ...value };
    if (next === undefined) {
      delete result[key];
    } else {
      result[key] = next;
    }
  }
  if (result === undefined) {
    return value;
  }
  // An object, such as a select's `fetch`, whose fields optional slots all left out is left out too.
  return Object.keys(result).length === 0 ? undefined : result;
}

function isListSlot(slot: QuerySlotNode): boolean {
  const { types } = slot.body;
  return typeof types === 'object' && 'list' in types;
}

/**
 * `next`, the substitution of the value `value` of a field or a node body:
 * the elements of a list node that replaces a slot, since a node body holds
 * a list as an array.
 */
function placed(value: unknown, next: unknown): unknown {
  return QueryListNode.is(next) && QuerySlotNode.is(value) ? next.body : next;
}

/** The node kinds whose `context` a context slot can fill. */
const LEVEL_KINDS: ReadonlySet<unknown> = new Set(['select', 'set_operation']);

/**
 * Checks the slots of a template body whose slots `owner` declared: each
 * slot in the body or in the arguments of a nested invocation is one of
 * `owner`'s, a context slot fills only the `context` of a select or set
 * operation, an optional slot fills only a field, and no measure holds a
 * slot. Throws a {@link QueryTemplateError} otherwise.
 */
export function validateTemplateBody(body: unknown, owner: object): void {
  validate(body, owner, 'value');
}

/** Where a value sits: a field or the whole body, an element of a list, or an invocation argument. */
type Place = 'value' | 'element' | 'argument';

function validate(value: unknown, owner: object, place: Place): void {
  if (QuerySlotNode.is(value)) {
    validateSlot(value, owner, place);
    return;
  }
  if (value instanceof QueryNodeBase) {
    if (!value.holdsSlot) {
      return;
    }
    if (QueryMeasureNode.is(value)) {
      // Rewrites keep measure nodes whole, so slots in their bodies cannot bind.
      throw new QueryTemplateError('A measure cannot contain template slots.');
    }
    if (QueryInvocationNode.is(value)) {
      for (const arg of value.arguments) {
        validate(arg, owner, 'argument');
      }
      return;
    }
    if (value.kind === 'native') {
      validate((value.body as { node: unknown }).node, owner, 'value');
      return;
    }
    validateBody(value.body, owner, LEVEL_KINDS.has(value.kind));
    return;
  }
  if (Array.isArray(value)) {
    for (const element of value) {
      validate(element, owner, 'element');
    }
    return;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof QuerySyntax)) {
    validateBody(value, owner, false);
  }
}

/** Checks the fields of a node body or a nested object; `level` tells whether `body` is a select's or set operation's. */
function validateBody(body: unknown, owner: object, level: boolean): void {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    validate(body, owner, 'value');
    return;
  }
  for (const key in body) {
    if (!Object.hasOwn(body, key)) {
      continue;
    }
    const child: unknown = (body as Record<string, unknown>)[key];
    if (key === 'context' && QuerySlotNode.is(child)) {
      if (!level || child.body.types !== 'context') {
        throw new QueryTemplateError(
          'Only a context slot can fill the context of a select or set operation.',
        );
      }
      validateSlot(child, owner, 'argument');
    } else if (key !== 'context') {
      // A fixed context holds no slot.
      validate(child, owner, 'value');
    }
  }
}

function validateSlot(slot: QuerySlotNode, owner: object, place: Place): void {
  if (slot.owner !== owner) {
    throw new QueryTemplateError('A template contains a slot owned by another instance.');
  }
  if (place === 'argument') {
    return;
  }
  const { types } = slot.body;
  if (types === 'context') {
    throw new QueryTemplateError(
      'A context slot can only fill the context of a select or set operation.',
    );
  }
  if (place === 'element' && isOptionalSlotType(types)) {
    throw new QueryTemplateError('An optional slot can only fill a field of a node.');
  }
}
