const UTF8 = new TextEncoder();

/**
 * A JSON value with its `JSON.stringify` text. A `json` codec column stores
 * the text without serializing the value again, and `JSON.stringify` of the
 * wrapper writes the value. The value must not change after construction.
 */
export class EncodedJson<T> {
  readonly value: T;
  readonly text: string;
  #bytes: Uint8Array | undefined;

  constructor(value: T) {
    this.value = value;
    this.text = JSON.stringify(value);
  }

  /** The UTF-8 encoding of {@link text}, encoded on the first read. */
  get bytes(): Uint8Array {
    this.#bytes ??= UTF8.encode(this.text);
    return this.#bytes;
  }

  toJSON(): T {
    return this.value;
  }

  static is(value: unknown): value is EncodedJson<unknown> {
    return value instanceof EncodedJson;
  }
}
