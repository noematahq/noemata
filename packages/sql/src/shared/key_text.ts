import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';

/**
 * Writes and hashes own texts. An own text is the JSON text of
 * `{"<kind>":<payload>}` in UTF-8, and its key is the MurmurHash3 hash of
 * that text.
 *
 * The texts are written into one module buffer. Writing a text can write and
 * hash another text after it, such as the text of a child query node, so the
 * buffer holds a stack of texts and `end` is the end of the top one.
 *
 * This module imports no query node classes, so the SQL worker can key
 * in-memory instructions and Arrow schemas without loading them.
 * @module
 */

const INITIAL_TEXT_BYTES = 4096;

/** The largest buffer kept once no text is being written; a larger one is replaced. */
const RETAINED_TEXT_BYTES = 1 << 16;

const QUOTE = '"'.charCodeAt(0);
const BACKSLASH = '\\'.charCodeAt(0);
const COLON = ':'.charCodeAt(0);
const OPEN_BRACE = '{'.charCodeAt(0);
const CLOSE_BRACE = '}'.charCodeAt(0);

let text = new Uint8Array(INITIAL_TEXT_BYTES);
let end = 0;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Removes the top text, which starts at `start`. */
function release(start: number): void {
  end = start;
  if (end === 0 && text.length > RETAINED_TEXT_BYTES) {
    text = new Uint8Array(INITIAL_TEXT_BYTES);
  }
}

/** Makes room for `length` more bytes. */
function reserve(length: number): void {
  if (end + length > text.length) {
    const grown = new Uint8Array(Math.max(text.length * 2, end + length));
    grown.set(text.subarray(0, end));
    text = grown;
  }
}

/** Writes the UTF-8 encoding of `value`. */
function writeEncoded(value: string): void {
  // UTF-8 takes at most three bytes for each UTF-16 code unit.
  reserve(value.length * 3);
  end += encoder.encodeInto(value, text.subarray(end)).written;
}

/** Describes a value without a key, such as `a symbol` or `an instance of Map`, for a key error. */
export function describeUnkeyable(value: unknown): string {
  if (typeof value === 'symbol') {
    return 'a symbol';
  }
  if (typeof value === 'function') {
    return 'a function';
  }
  const constructor = (value as { constructor?: { name?: string } }).constructor;
  return `an instance of ${constructor?.name ?? 'an object without a prototype'}`;
}

/** Writes own texts into the module buffer and returns their keys. */
export class KeyText {
  /**
   * Writes the own text `{"<kind>":<payload>}` of `kind`, whose payload
   * `write` writes from `body`, and returns where it starts.
   */
  #writeOwn<B>(kind: string, write: (text: this, body: B) => void, body: B): number {
    const start = end;
    try {
      this.byte(OPEN_BRACE);
      this.string(kind);
      this.byte(COLON);
      write(this, body);
      this.byte(CLOSE_BRACE);
    } catch (error) {
      release(start);
      throw error;
    }
    return start;
  }

  /** The MurmurHash3 key of the own text of `kind` whose payload `write` writes from `body`. */
  hashPayload<B>(kind: string, write: (text: this, body: B) => void, body: B): string {
    const start = this.#writeOwn(kind, write, body);
    try {
      return hashBytes128(text, start, end);
    } finally {
      release(start);
    }
  }

  /** The own text of `kind` whose payload `write` writes from `body`. */
  decodePayload<B>(kind: string, write: (text: this, body: B) => void, body: B): string {
    const start = this.#writeOwn(kind, write, body);
    try {
      return decoder.decode(text.subarray(start, end));
    } finally {
      release(start);
    }
  }

  /** The end of the text being written, for {@link truncate}. */
  protected get position(): number {
    return end;
  }

  /** Removes what was written after `position` of the text being written. */
  protected truncate(position: number): void {
    end = position;
  }

  byte(byte: number): void {
    reserve(1);
    text[end++] = byte;
  }

  /** Writes `value`, which holds ASCII characters only. */
  ascii(value: string): void {
    reserve(value.length);
    for (let index = 0; index < value.length; index++) {
      text[end++] = value.charCodeAt(index);
    }
  }

  /** Writes `value` as `JSON.stringify` writes it, in UTF-8. */
  string(value: string): void {
    reserve(value.length + 2);
    const start = end;
    text[end++] = QUOTE;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code < 0x20 || code >= 0x7f || code === QUOTE || code === BACKSLASH) {
        end = start;
        writeEncoded(JSON.stringify(value));
        return;
      }
      text[end++] = code;
    }
    text[end++] = QUOTE;
  }

  /**
   * Writes `value` as a JSON string nested inside another JSON string.
   */
  stringInString(value: string): void {
    reserve(value.length + 4);
    const start = end;
    text[end++] = BACKSLASH;
    text[end++] = QUOTE;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code < 0x20 || code >= 0x7f || code === QUOTE || code === BACKSLASH) {
        end = start;
        const escaped = JSON.stringify(JSON.stringify(value));
        writeEncoded(escaped.slice(1, -1));
        return;
      }
      text[end++] = code;
    }
    text[end++] = BACKSLASH;
    text[end++] = QUOTE;
  }
}
