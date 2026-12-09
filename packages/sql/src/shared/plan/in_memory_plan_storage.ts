import { canShareMemory } from '@noemata/std/shared_memory.ts';
import { InMemoryPlanStorageError } from './in_memory_plan_storage_error.ts';

const VERSION = 0x4e495001;
const HEADER_BYTES = 8;
const TAG = {
  null: 0,
  undefined: 1,
  false: 2,
  true: 3,
  number: 4,
  string: 5,
  bigint: 6,
  array: 7,
  object: 8,
} as const;

/**
 * Build immutable storage of a plan value of plain data records: a bound
 * plan, or a fragment body. Browsers without shared memory use cloneable
 * storage.
 */
export function encodeInMemoryPlanValue(value: unknown): ArrayBufferLike {
  const writer = new PlanWriter(canShareMemory());
  return writer.finish(value);
}

/**
 * Read a value {@link encodeInMemoryPlanValue} stored, preserving shared
 * object identities. The caller knows the type it stored.
 */
export function decodeInMemoryPlanValue(buffer: ArrayBufferLike): unknown {
  return new PlanReader(buffer).root();
}

/** Encodes a plan value into its storage. */
class PlanWriter {
  readonly #shared: boolean;
  /** Temporary plain buffer; {@link finish} copies the encoded value into its storage. */
  #buffer: ArrayBuffer;
  #view: DataView;
  #used = HEADER_BYTES;
  readonly #objects = new Map<object, number>();
  readonly #strings = new Map<string, number>();

  constructor(shared: boolean) {
    this.#shared = shared;
    this.#buffer = new ArrayBuffer(4096);
    this.#view = new DataView(this.#buffer);
  }

  #record(tag: number, length: number, payloadBytes: number): number {
    const offset = this.#used;
    const end = offset + 8 + Math.ceil(payloadBytes / 8) * 8;
    if (end > 0xffffffff) {
      throw new InMemoryPlanStorageError('An in-memory plan exceeds the binary offset range.');
    }
    if (end > this.#buffer.byteLength) {
      const next = new ArrayBuffer(Math.max(end, this.#buffer.byteLength * 2));
      new Uint8Array(next).set(new Uint8Array(this.#buffer, 0, this.#used));
      this.#buffer = next;
      this.#view = new DataView(next);
    }
    this.#used = end;
    this.#view.setUint32(offset, tag, true);
    this.#view.setUint32(offset + 4, length, true);
    return offset;
  }

  #string(value: string): number {
    const existing = this.#strings.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const offset = this.#record(TAG.string, value.length, value.length * 2);
    for (let index = 0; index < value.length; index++) {
      this.#view.setUint16(offset + 8 + index * 2, value.charCodeAt(index), true);
    }
    this.#strings.set(value, offset);
    return offset;
  }

  #value(value: unknown): number {
    if (value === null || value === undefined || typeof value === 'boolean') {
      const tag =
        value === null
          ? TAG.null
          : value === undefined
            ? TAG.undefined
            : value
              ? TAG.true
              : TAG.false;
      return this.#record(tag, 0, 0);
    }
    if (typeof value === 'number') {
      const offset = this.#record(TAG.number, 0, 8);
      this.#view.setFloat64(offset + 8, value, true);
      return offset;
    }
    if (typeof value === 'string') {
      return this.#string(value);
    }
    if (typeof value === 'bigint') {
      const offset = this.#record(TAG.bigint, 0, 4);
      const text = this.#string(String(value));
      this.#view.setUint32(offset + 8, text, true);
      return offset;
    }
    if (typeof value !== 'object') {
      throw new InMemoryPlanStorageError(`Unsupported in-memory plan value: ${typeof value}.`);
    }
    const existing = this.#objects.get(value);
    if (existing !== undefined) {
      return existing;
    }
    if (Array.isArray(value)) {
      const offset = this.#record(TAG.array, value.length, value.length * 4);
      this.#objects.set(value, offset);
      for (let index = 0; index < value.length; index++) {
        const child = this.#value(value[index]);
        this.#view.setUint32(offset + 8 + index * 4, child, true);
      }
      return offset;
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new InMemoryPlanStorageError('An in-memory plan must contain only data records.');
    }
    // `Object.keys` lists the keys in the order `Object.entries` does, without an array per entry.
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const offset = this.#record(TAG.object, keys.length, keys.length * 8);
    this.#objects.set(value, offset);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]!;
      const name = this.#string(key);
      const child = this.#value(record[key]);
      this.#view.setUint32(offset + 8 + index * 8, name, true);
      this.#view.setUint32(offset + 12 + index * 8, child, true);
    }
    return offset;
  }

  finish(value: unknown): ArrayBufferLike {
    const root = this.#value(value);
    this.#view.setUint32(0, VERSION, true);
    this.#view.setUint32(4, root, true);
    const result = this.#shared ? new SharedArrayBuffer(this.#used) : new ArrayBuffer(this.#used);
    new Uint8Array(result).set(new Uint8Array(this.#buffer, 0, this.#used));
    return result;
  }
}

class PlanReader {
  readonly #view: DataView;
  readonly #values = new Map<number, unknown>();

  constructor(buffer: ArrayBufferLike) {
    this.#view = new DataView(buffer);
    if (buffer.byteLength < HEADER_BYTES || this.#view.getUint32(0, true) !== VERSION) {
      throw new InMemoryPlanStorageError('Unknown in-memory plan storage version.');
    }
  }

  #range(offset: number, length: number): void {
    if (offset < HEADER_BYTES || offset % 8 !== 0 || offset + length > this.#view.byteLength) {
      throw new InMemoryPlanStorageError('Invalid in-memory plan record range.');
    }
  }

  #value(offset: number): unknown {
    if (this.#values.has(offset)) {
      return this.#values.get(offset);
    }
    this.#range(offset, 8);
    const tag = this.#view.getUint32(offset, true);
    const length = this.#view.getUint32(offset + 4, true);
    let value: unknown;
    switch (tag) {
      case TAG.null:
        value = null;
        break;
      case TAG.undefined:
        value = undefined;
        break;
      case TAG.false:
        value = false;
        break;
      case TAG.true:
        value = true;
        break;
      case TAG.number:
        this.#range(offset, 16);
        value = this.#view.getFloat64(offset + 8, true);
        break;
      case TAG.string: {
        this.#range(offset, 8 + length * 2);
        let text = '';
        for (let index = 0; index < length; index++) {
          text += String.fromCharCode(this.#view.getUint16(offset + 8 + index * 2, true));
        }
        value = text;
        break;
      }
      case TAG.bigint: {
        this.#range(offset, 12);
        const text = this.#value(this.#view.getUint32(offset + 8, true));
        if (typeof text !== 'string') {
          throw new InMemoryPlanStorageError('Invalid in-memory bigint literal.');
        }
        value = BigInt(text);
        break;
      }
      case TAG.array: {
        this.#range(offset, 8 + length * 4);
        const items: unknown[] = [];
        this.#values.set(offset, items);
        for (let index = 0; index < length; index++) {
          items.push(this.#value(this.#view.getUint32(offset + 8 + index * 4, true)));
        }
        return items;
      }
      case TAG.object: {
        this.#range(offset, 8 + length * 8);
        const record: Record<string, unknown> = {};
        this.#values.set(offset, record);
        for (let index = 0; index < length; index++) {
          const key = this.#value(this.#view.getUint32(offset + 8 + index * 8, true));
          if (typeof key !== 'string') {
            throw new InMemoryPlanStorageError('Invalid in-memory plan field name.');
          }
          Object.defineProperty(record, key, {
            value: this.#value(this.#view.getUint32(offset + 12 + index * 8, true)),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return record;
      }
      default:
        throw new InMemoryPlanStorageError(`Unknown in-memory plan record tag: ${tag}.`);
    }
    this.#values.set(offset, value);
    return value;
  }

  root(): unknown {
    return this.#value(this.#view.getUint32(4, true));
  }
}
