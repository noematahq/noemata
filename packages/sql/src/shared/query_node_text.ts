import { KeyText, describeUnkeyable } from './key_text.ts';
import { QueryMeasure } from './query_measure.ts';
import { QueryNodeBase } from './query_node_base.ts';

/**
 * Writes and hashes the own texts of query nodes. A node's own text is the
 * JSON text of `{"<key kind>":<payload>}`, written as `JSON.stringify` writes it
 * in UTF-8, with bigints as strings with an `n` suffix and each child node as
 * `{"\u0000":"<key>"}`. A list node's key folds one such text for each
 * element (see `QueryListNode`). A {@link QueryNodeText} decides which key a
 * child writes. The texts share the module buffer of {@link KeyText}.
 * @module
 */

const COMMA = ','.charCodeAt(0);
const COLON = ':'.charCodeAt(0);
const OPEN_BRACKET = '['.charCodeAt(0);
const CLOSE_BRACKET = ']'.charCodeAt(0);
const OPEN_BRACE = '{'.charCodeAt(0);
const CLOSE_BRACE = '}'.charCodeAt(0);

/** `{"\u0000":"`, the start of the object that marks a child node. */
const CHILD_START = '{"\\u0000":"';

/**
 * Writes own texts into the module buffer. The writer's `childKey` decides
 * which key a child node writes. A payload that holds a value the encoding
 * cannot tell apart from another, such as a function, a symbol, a `Map`, or
 * an instance of another class, is still written as JSON writes it, and the
 * writer records a refusal for it.
 */
export class QueryNodeText extends KeyText {
  readonly #childKey: (node: QueryNodeBase<string, unknown>, text: QueryNodeText) => string;
  /** What the text being written holds that has no key, if anything. */
  refusal: string | undefined;
  /** Whether the text being written reaches a native, authored, or invocation node, as the writer's `childKey` records it. */
  wrapped = false;
  /** Whether the text being written reaches a text leaf that no dialect has read, whose structural key changes when it parses. */
  unread = false;

  constructor(childKey: (node: QueryNodeBase<string, unknown>, text: QueryNodeText) => string) {
    super();
    this.#childKey = childKey;
  }

  /** The MurmurHash3 key of `node`'s own text. */
  hash(node: QueryNodeBase<string, unknown>): string {
    return this.hashPayload(node.keyKind, writeNodeKey, node);
  }

  /** `node`'s own text. */
  decode(node: QueryNodeBase<string, unknown>): string {
    return this.decodePayload(node.keyKind, writeNodeKey, node);
  }

  /** Writes the reference to the child `node`: `{"\u0000":"<key>"}`. */
  child(node: QueryNodeBase<string, unknown>): void {
    // Writing the child's text, if its key is not cached, releases it again,
    // which restores the end of this text.
    const key = this.#childKey(node, this);
    this.ascii(CHILD_START);
    this.ascii(key);
    this.ascii('"}');
  }

  /** The key that a reference to the child `node` writes, recorded as {@link child} records it. */
  keyOf(node: QueryNodeBase<string, unknown>): string {
    return this.#childKey(node, this);
  }

  /** The key of an empty list of `kind`: the MurmurHash3 key of `{"<kind>":[]}`. */
  emptyListKey(kind: string): string {
    return this.hashPayload(kind, writeEmptyList, undefined);
  }

  /** The text that {@link emptyListKey} hashes. */
  emptyListText(kind: string): string {
    return this.decodePayload(kind, writeEmptyList, undefined);
  }

  /**
   * The key of the list of `kind` whose key without its last element is
   * `key` and whose last element is `node`: the MurmurHash3 key of
   * `{"<kind>":["<key>",{"\u0000":"<key of node>"}]}`.
   */
  foldKey(kind: string, key: string, node: QueryNodeBase<string, unknown>): string {
    return this.hashPayload(kind, writeFoldStep, { key, node });
  }

  /** The text that {@link foldKey} hashes. */
  foldText(kind: string, key: string, node: QueryNodeBase<string, unknown>): string {
    return this.decodePayload(kind, writeFoldStep, { key, node });
  }

  /** Writes `value`, or `null` for a value JSON leaves out; see {@link value}. */
  payload(value: unknown, syntax: boolean): void {
    if (!this.value(value, syntax)) {
      this.ascii('null');
    }
  }

  /**
   * Writes `value` as `JSON.stringify` writes it, with bigints as strings
   * with an `n` suffix and, when `syntax` is set, each query node as a child
   * reference. Without `syntax`, a query node is written as data. Returns
   * `false` and writes nothing for a value JSON leaves out.
   */
  value(value: unknown, syntax: boolean): boolean {
    switch (typeof value) {
      case 'string':
        this.string(value);
        return true;
      case 'number':
        this.ascii(Number.isFinite(value) ? String(value) : 'null');
        return true;
      case 'boolean':
        this.ascii(value ? 'true' : 'false');
        return true;
      case 'bigint':
        this.ascii(`"${value}n"`);
        return true;
      case 'object':
        break;
      case 'undefined':
        return false;
      default:
        this.refusal ??= describeUnkeyable(value);
        return false;
    }
    if (value === null) {
      this.ascii('null');
      return true;
    }
    if (value instanceof QueryNodeBase) {
      if (value.isObjectNode) {
        this.refusal ??= `an object node of kind ${JSON.stringify(value.kind)}`;
      } else if (syntax) {
        this.child(value);
        return true;
      }
    } else if (!isKeyData(value)) {
      this.refusal ??= describeUnkeyable(value);
    }
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
      return this.value((value as { toJSON: () => unknown }).toJSON(), syntax);
    }
    if (Array.isArray(value)) {
      this.byte(OPEN_BRACKET);
      for (let index = 0; index < value.length; index++) {
        if (index > 0) {
          this.byte(COMMA);
        }
        this.payload(value[index], syntax);
      }
      this.byte(CLOSE_BRACKET);
      return true;
    }
    this.#fields(value, syntax, NO_NAMES, undefined);
    return true;
  }

  /**
   * Writes `body` as a payload, replacing each named field's value with
   * `inline(value)`.
   */
  fieldsWith(body: object, names: readonly string[], inline: (value: unknown) => unknown): void {
    this.#fields(body, true, names, inline);
  }

  /**
   * Writes own enumerable fields in `Object.keys` order, omitting fields
   * whose values JSON serialization omits. `inline` replaces named values.
   */
  #fields(
    value: object,
    syntax: boolean,
    names: readonly string[],
    inline: ((value: unknown) => unknown) | undefined,
  ): void {
    this.byte(OPEN_BRACE);
    let first = true;
    // `for…in` over own fields visits them in `Object.keys` order without building the key list.
    for (const key in value) {
      if (!Object.hasOwn(value, key)) {
        continue;
      }
      const member = this.position;
      if (!first) {
        this.byte(COMMA);
      }
      this.string(key);
      this.byte(COLON);
      const field: unknown = (value as Record<string, unknown>)[key];
      if (this.value(inline !== undefined && names.includes(key) ? inline(field) : field, syntax)) {
        first = false;
      } else {
        this.truncate(member);
      }
    }
    this.byte(CLOSE_BRACE);
  }
}

/** The field names of a {@link QueryNodeText.value} object, which inlines no field. */
const NO_NAMES: readonly string[] = [];

/** Writes the payload of an empty list. */
function writeEmptyList(text: QueryNodeText): void {
  text.ascii('[]');
}

/** Writes the payload of one step of a list key: `["<key>",{"\u0000":"<key of node>"}]`. */
function writeFoldStep(
  text: QueryNodeText,
  { key, node }: { readonly key: string; readonly node: QueryNodeBase<string, unknown> },
): void {
  text.ascii('["');
  text.ascii(key);
  text.ascii('",');
  text.child(node);
  text.ascii(']');
}

/** Writes the payload of `node`. */
function writeNodeKey(text: QueryNodeText, node: QueryNodeBase<string, unknown>): void {
  node.writeKey(text);
}

/** Whether `value` is an object the encoding writes from its own fields without a refusal. */
function isKeyData(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return (
    prototype === Object.prototype ||
    prototype === null ||
    Array.isArray(value) ||
    value instanceof Date ||
    value instanceof QueryMeasure
  );
}
