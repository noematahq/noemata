import { describe, expect, it } from 'vitest';
import {
  BinaryBuffer,
  writeBoolean,
  writeDateTime64Nano,
  writeDateTimeNano,
  writeFloat64LE,
  writeInt32LE,
  writeInt64LE,
  writeString,
  writeStringMap,
  writeUInt32LE,
  writeUInt64LE,
  writeUInt8,
  writeVarUInt,
} from './binary.ts';

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function encode(fn: (buf: BinaryBuffer) => void): Uint8Array {
  const buf = new BinaryBuffer();
  fn(buf);
  return buf.toUint8Array();
}

describe('binary primitives', () => {
  it('varuint encodes single-byte values', () => {
    expect(encode((b) => writeVarUInt(b, 0))).toEqual(bytes(0));
    expect(encode((b) => writeVarUInt(b, 127))).toEqual(bytes(127));
  });

  it('varuint encodes multi-byte values (LEB128)', () => {
    expect(encode((b) => writeVarUInt(b, 128))).toEqual(bytes(0x80, 0x01));
    expect(encode((b) => writeVarUInt(b, 300))).toEqual(bytes(0xac, 0x02));
    expect(encode((b) => writeVarUInt(b, 16383))).toEqual(bytes(0xff, 0x7f));
    expect(encode((b) => writeVarUInt(b, 16384))).toEqual(bytes(0x80, 0x80, 0x01));
  });

  it('varuint rejects negatives', () => {
    expect(() => encode((b) => writeVarUInt(b, -1))).toThrow(/non-negative/);
  });

  it('writeString writes varuint length followed by UTF-8 bytes', () => {
    expect(encode((b) => writeString(b, ''))).toEqual(bytes(0));
    expect(encode((b) => writeString(b, 'a'))).toEqual(bytes(1, 0x61));
    expect(encode((b) => writeString(b, 'ab'))).toEqual(bytes(2, 0x61, 0x62));
    // Multi-byte UTF-8: U+00E9 ("é") = 0xC3 0xA9
    expect(encode((b) => writeString(b, 'é'))).toEqual(bytes(2, 0xc3, 0xa9));
  });

  it('writes fixed-size integers little-endian', () => {
    expect(encode((b) => writeUInt8(b, 0xff))).toEqual(bytes(0xff));
    expect(encode((b) => writeUInt32LE(b, 0x12345678))).toEqual(bytes(0x78, 0x56, 0x34, 0x12));
    expect(encode((b) => writeInt32LE(b, -1))).toEqual(bytes(0xff, 0xff, 0xff, 0xff));
    expect(encode((b) => writeUInt64LE(b, 0n))).toEqual(bytes(0, 0, 0, 0, 0, 0, 0, 0));
    expect(encode((b) => writeUInt64LE(b, 0x0102030405060708n))).toEqual(
      bytes(0x08, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01),
    );
  });

  it("writeInt64LE round-trips negatives via two's complement", () => {
    expect(encode((b) => writeInt64LE(b, -1n))).toEqual(
      bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff),
    );
  });

  it('writeFloat64LE encodes IEEE-754', () => {
    // 1.0 = 0x3FF0000000000000
    expect(encode((b) => writeFloat64LE(b, 1.0))).toEqual(bytes(0, 0, 0, 0, 0, 0, 0xf0, 0x3f));
  });

  it('writeBoolean uses UInt8 0/1', () => {
    expect(encode((b) => writeBoolean(b, false))).toEqual(bytes(0));
    expect(encode((b) => writeBoolean(b, true))).toEqual(bytes(1));
  });

  it('writeDateTime64Nano rejects values outside the Int64 range', () => {
    const INT64_MAX = (1n << 63n) - 1n;
    const INT64_MIN = -(1n << 63n);
    expect(() => encode((b) => writeDateTime64Nano(b, INT64_MAX + 1n))).toThrow(
      /out of Int64 range/,
    );
    expect(() => encode((b) => writeDateTime64Nano(b, INT64_MIN - 1n))).toThrow(
      /out of Int64 range/,
    );
    // The boundary values themselves are allowed.
    expect(() => encode((b) => writeDateTime64Nano(b, INT64_MAX))).not.toThrow();
    expect(() => encode((b) => writeDateTime64Nano(b, INT64_MIN))).not.toThrow();
  });

  it('writeDateTimeNano is a UInt32 of whole seconds', () => {
    expect({
      epoch: encode((b) => writeDateTimeNano(b, 0n)),
      truncated: encode((b) => writeDateTimeNano(b, 1_999_999_999n)),
      last: encode((b) => writeDateTimeNano(b, 4_294_967_295_999_999_999n)),
    }).toEqual({
      epoch: bytes(0, 0, 0, 0),
      truncated: bytes(1, 0, 0, 0),
      last: bytes(255, 255, 255, 255),
    });
  });

  it('writeDateTimeNano rejects times a DateTime cannot hold', () => {
    expect(() => encode((b) => writeDateTimeNano(b, -1n))).toThrow(
      'DateTime value out of UInt32 range',
    );
    expect(() => encode((b) => writeDateTimeNano(b, 4_294_967_296_000_000_000n))).toThrow(
      'DateTime value out of UInt32 range',
    );
  });

  it('writeDateTime64Nano is an Int64 of nanos', () => {
    expect(encode((b) => writeDateTime64Nano(b, 1n))).toEqual(bytes(1, 0, 0, 0, 0, 0, 0, 0));
  });

  it('writeStringMap writes count then key/value pairs', () => {
    expect(encode((b) => writeStringMap(b, { a: 'x', b: 'yz' }))).toEqual(
      bytes(2, 1, 0x61, 1, 0x78, 1, 0x62, 2, 0x79, 0x7a),
    );
    expect(encode((b) => writeStringMap(b, {}))).toEqual(bytes(0));
  });

  it('BinaryBuffer grows when writing past initial capacity', () => {
    const buf = new BinaryBuffer(2);
    buf.writeBytes(new Uint8Array([1, 2, 3, 4, 5]));
    expect(buf.toUint8Array()).toEqual(bytes(1, 2, 3, 4, 5));
  });
});
