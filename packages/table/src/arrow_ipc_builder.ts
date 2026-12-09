import { Builder, writeInt32 } from '@uwdata/flechette/src/encode/builder.js';
import { readInt16 } from '@uwdata/flechette/src/util/read.js';

/** FlatBuffer builder with shared object methods and number-based metadata writes. */
export class ArrowIPCBuilder extends Builder {
  override addObject(fields: number, write?: (object: ArrowIPCObject) => void): number {
    const object = new ArrowIPCObject(this, fields);
    write?.(object);
    return object.finish();
  }

  override writeInt64(value: number): void {
    if (Number.isSafeInteger(value)) {
      this.writeInt32(Math.floor(value / 4294967296));
      this.writeInt32(value >>> 0);
    } else {
      super.writeInt64(value);
    }
  }
}

/** One FlatBuffer table, with field offsets relative to the buffer's end. */
class ArrowIPCObject {
  readonly #builder: Builder;
  readonly #slots: number[];
  readonly #start: number;

  constructor(builder: Builder, fields: number) {
    this.#builder = builder;
    this.#slots = new Array<number>(fields).fill(0);
    this.#start = builder.offset();
  }

  addInt8(index: number, value: number, fallback: number): void {
    if (value !== fallback) {
      this.#builder.addInt8(value);
      this.#slots[index] = this.#builder.offset();
    }
  }

  addInt16(index: number, value: number, fallback: number): void {
    if (value !== fallback) {
      this.#builder.addInt16(value);
      this.#slots[index] = this.#builder.offset();
    }
  }

  addInt32(index: number, value: number, fallback: number): void {
    if (value !== fallback) {
      this.#builder.addInt32(value);
      this.#slots[index] = this.#builder.offset();
    }
  }

  addInt64(index: number, value: number, fallback: number): void {
    if (value !== fallback) {
      this.#builder.addInt64(value);
      this.#slots[index] = this.#builder.offset();
    }
  }

  addOffset(index: number, value: number, fallback: number): void {
    if (value !== fallback) {
      this.#builder.addOffset(value);
      this.#slots[index] = this.#builder.offset();
    }
  }

  finish(): number {
    const builder = this.#builder;
    builder.addInt32(0);
    const object = builder.offset();
    let fields = this.#slots.length;
    while (fields > 0 && this.#slots[fields - 1] === 0) {
      fields--;
    }
    for (let index = fields - 1; index >= 0; index--) {
      const slot = this.#slots[index]!;
      builder.addInt16(slot === 0 ? 0 : object - slot);
    }
    builder.addInt16(object - this.#start);
    const size = (fields + 2) * 2;
    builder.addInt16(size);
    const offset = this.#matchingVtable(size);
    if (offset === null) {
      const next = builder.offset();
      builder.vtables.push(next);
      writeInt32(builder.buf, builder.buf.length - object, next - object);
    } else {
      builder.space = builder.buf.length - object;
      writeInt32(builder.buf, builder.space, offset - object);
    }
    return object;
  }

  #matchingVtable(size: number): number | null {
    const { buf, space, vtables } = this.#builder;
    for (const offset of vtables) {
      const start = buf.length - offset;
      let index = 0;
      while (index < size && readInt16(buf, space + index) === readInt16(buf, start + index)) {
        index += 2;
      }
      if (index === size) {
        return offset;
      }
    }
    return null;
  }
}
