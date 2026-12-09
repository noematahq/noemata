const TEXT_ENCODER = new TextEncoder();

/**
 * Append-only byte buffer backed by a growable Uint8Array. Doubles
 * capacity on overflow. `toUint8Array()` returns a sub-view, not a copy,
 * so the buffer must not be written to after read-out.
 */
export class BinaryBuffer {
  private _buf: Uint8Array;
  private _len: number;

  constructor(initialCapacity = 256) {
    this._buf = new Uint8Array(initialCapacity);
    this._len = 0;
  }

  get length(): number {
    return this._len;
  }

  reserve(extra: number): void {
    const needed = this._len + extra;
    if (needed > this._buf.length) {
      let next = this._buf.length * 2;
      while (next < needed) {
        next *= 2;
      }
      const grown = new Uint8Array(next);
      grown.set(this._buf.subarray(0, this._len));
      this._buf = grown;
    }
  }

  writeByte(byte: number): void {
    this.reserve(1);
    this._buf[this._len++] = byte & 0xff;
  }

  writeBytes(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this._buf.set(bytes, this._len);
    this._len += bytes.length;
  }

  toUint8Array(): Uint8Array {
    return this._buf.subarray(0, this._len);
  }
}

/** LEB128 varuint. Same encoding as Protobuf/ClickHouse VarInt. */
export function writeVarUInt(buf: BinaryBuffer, value: number | bigint): void {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n) {
    throw new Error(`writeVarUInt: value must be non-negative, got ${v}`);
  }
  while (v >= 0x80n) {
    buf.writeByte(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  buf.writeByte(Number(v));
}

/** ClickHouse `String`: varuint(length) + UTF-8 bytes. */
export function writeString(buf: BinaryBuffer, value: string): void {
  const bytes = TEXT_ENCODER.encode(value);
  writeVarUInt(buf, bytes.length);
  buf.writeBytes(bytes);
}

export function writeUInt8(buf: BinaryBuffer, value: number): void {
  buf.writeByte(value & 0xff);
}

export function writeUInt32LE(buf: BinaryBuffer, value: number): void {
  buf.reserve(4);
  buf.writeByte(value & 0xff);
  buf.writeByte((value >>> 8) & 0xff);
  buf.writeByte((value >>> 16) & 0xff);
  buf.writeByte((value >>> 24) & 0xff);
}

export function writeInt32LE(buf: BinaryBuffer, value: number): void {
  writeUInt32LE(buf, value | 0);
}

export function writeUInt64LE(buf: BinaryBuffer, value: bigint | number): void {
  const v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n) {
    throw new Error(`writeUInt64LE: value must be non-negative, got ${v}`);
  }
  const lo = Number(v & 0xffffffffn);
  const hi = Number((v >> 32n) & 0xffffffffn);
  writeUInt32LE(buf, lo);
  writeUInt32LE(buf, hi);
}

export function writeInt64LE(buf: BinaryBuffer, value: bigint | number): void {
  const v = typeof value === 'bigint' ? value : BigInt(value);
  // Two's complement: treat as UInt64 representation
  const lo = Number(v & 0xffffffffn);
  const hi = Number((v >> 32n) & 0xffffffffn);
  writeUInt32LE(buf, lo);
  writeUInt32LE(buf, hi);
}

const FLOAT_VIEW_AB = new ArrayBuffer(8);
const FLOAT_VIEW = new DataView(FLOAT_VIEW_AB);
const FLOAT_VIEW_BYTES = new Uint8Array(FLOAT_VIEW_AB);

export function writeFloat64LE(buf: BinaryBuffer, value: number): void {
  FLOAT_VIEW.setFloat64(0, value, true);
  buf.writeBytes(FLOAT_VIEW_BYTES);
}

export function writeBoolean(buf: BinaryBuffer, value: boolean): void {
  buf.writeByte(value ? 1 : 0);
}

const INT64_MAX = (1n << 63n) - 1n; // ~ 2262-04-11T23:47:16.854Z when divided by 1e9
const INT64_MIN = -(1n << 63n); // ~ 1677-09-21T00:12:43.146Z

/**
 * ClickHouse `DateTime64(9)` stores nanoseconds since the Unix epoch as
 * a 64-bit signed integer (precision 9 = scaling factor 10^9, so the
 * stored value equals nanoseconds directly).
 *
 * Validates the value fits in Int64 — values outside the range
 * (~1677 – 2262) would wrap silently via two's complement and land in
 * the wrong partition.
 */
export function writeDateTime64Nano(buf: BinaryBuffer, nanos: bigint): void {
  if (nanos > INT64_MAX || nanos < INT64_MIN) {
    throw new Error(`DateTime64(9) value out of Int64 range (~1677-2262 AD): ${nanos}ns`);
  }
  writeInt64LE(buf, nanos);
}

const NANOS_PER_SECOND = 1_000_000_000n;
const UINT32_MAX = (1n << 32n) - 1n; // 2106-02-07T06:28:15Z in seconds

/**
 * Writes `nanos`, nanoseconds since the Unix epoch, as a ClickHouse
 * `DateTime`: whole seconds in a 32-bit unsigned integer. The fraction of a
 * second is dropped, as the OpenTelemetry Collector's ClickHouse exporter
 * drops it for the time columns of its metric tables.
 *
 * Throws for a time before 1970 or after 2106, which the type cannot hold.
 */
export function writeDateTimeNano(buf: BinaryBuffer, nanos: bigint): void {
  const seconds = nanos / NANOS_PER_SECOND;
  if (nanos < 0n || seconds > UINT32_MAX) {
    throw new Error(`DateTime value out of UInt32 range (1970-2106 AD): ${nanos}ns`);
  }
  writeUInt32LE(buf, Number(seconds));
}

/** ClickHouse `Array(T)`: varuint(N) followed by N items. */
export function writeArray<T>(
  buf: BinaryBuffer,
  items: readonly T[],
  writeItem: (buf: BinaryBuffer, item: T) => void,
): void {
  writeVarUInt(buf, items.length);
  for (const item of items) {
    writeItem(buf, item);
  }
}

/**
 * ClickHouse `Map(K, V)`: varuint(N) followed by N (key, value) pairs.
 * Iteration order is whatever `Object.keys` returns.
 */
export function writeStringMap(buf: BinaryBuffer, entries: Record<string, string>): void {
  const keys = Object.keys(entries);
  writeVarUInt(buf, keys.length);
  for (const key of keys) {
    writeString(buf, key);
    writeString(buf, entries[key]);
  }
}
