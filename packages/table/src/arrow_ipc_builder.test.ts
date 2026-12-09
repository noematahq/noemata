import { expect, it } from 'vitest';
import { Builder } from '@uwdata/flechette/src/encode/builder.js';
import { MemorySink } from '@uwdata/flechette/src/encode/sink.js';
import { ArrowIPCBuilder } from './arrow_ipc_builder.ts';

it('matches signed metadata integers, nested objects, defaults and repeated vtables', () => {
  function encode(Constructor: typeof Builder): Uint8Array {
    const sink = new MemorySink();
    const builder = new Constructor(sink);
    for (const value of [
      0,
      1,
      -1,
      2 ** 32 - 1,
      2 ** 32,
      -(2 ** 32),
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
    ]) {
      for (let repeat = 0; repeat < 2; repeat++) {
        const object = builder.addObject(7, (fields) => {
          const text = builder.addString(`value-${value}`);
          const child = builder.addObject(2, (nested) => {
            nested.addOffset(0, text, 0);
            nested.addInt16(1, 4, 4);
          });
          fields.addInt8(0, 1, 0);
          fields.addInt16(1, -20, 0);
          fields.addInt32(2, 100000, 0);
          fields.addInt64(3, value, 0);
          fields.addOffset(4, child, 0);
        });
        builder.finish(object);
      }
      builder.flush();
    }
    return sink.finish()!;
  }
  expect(encode(ArrowIPCBuilder)).toEqual(encode(Builder));
});
