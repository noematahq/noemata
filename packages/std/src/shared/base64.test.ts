import { describe, expect, test, vi } from 'vitest';
import { base64ToUint8Array, uint8ArrayToBase64 } from './base64.ts';

/** Encodes `bytes` without the `Buffer` global, as a browser does. */
function encodeWithoutBuffer(bytes: Uint8Array): string {
  vi.stubGlobal('Buffer', undefined);
  try {
    return uint8ArrayToBase64(bytes);
  } finally {
    vi.unstubAllGlobals();
  }
}

describe.each([
  { runtime: 'with Buffer', encode: uint8ArrayToBase64 },
  { runtime: 'without Buffer', encode: encodeWithoutBuffer },
])('$runtime', ({ encode }) => {
  function roundTrip(bytes: Uint8Array): { encoded: string; decoded: number[] } {
    const encoded = encode(bytes);
    return { encoded, decoded: [...base64ToUint8Array(encoded)] };
  }

  test('round-trips empty input and lengths 1 to 4 with padding', () => {
    expect(
      [0, 1, 2, 3, 4].map((length) => roundTrip(Uint8Array.from({ length }, (_, i) => 250 + i))),
    ).toEqual([
      { encoded: '', decoded: [] },
      { encoded: '+g==', decoded: [250] },
      { encoded: '+vs=', decoded: [250, 251] },
      { encoded: '+vv8', decoded: [250, 251, 252] },
      { encoded: '+vv8/Q==', decoded: [250, 251, 252, 253] },
    ]);
  });

  test('encodes known text', () => {
    expect(encode(new TextEncoder().encode('Noemata base64'))).toBe('Tm9lbWF0YSBiYXNlNjQ=');
  });

  test('encodes only the bytes of a subarray view', () => {
    const view = Uint8Array.from([0, 1, 2, 3, 4, 5]).subarray(2, 5);
    expect({ byteOffset: view.byteOffset, ...roundTrip(view) }).toEqual({
      byteOffset: 2,
      encoded: 'AgME',
      decoded: [2, 3, 4],
    });
  });

  test('round-trips bytes larger than one encoding chunk', () => {
    const bytes = Uint8Array.from({ length: 0x8000 * 2 + 3 }, (_, i) => i % 256);
    const encoded = encode(bytes);
    expect({
      matchesBuffer: encoded === Buffer.from(bytes).toString('base64'),
      roundTrip: base64ToUint8Array(encoded),
    }).toEqual({ matchesBuffer: true, roundTrip: bytes });
  });
});

test('decodes text without padding and with ASCII whitespace', () => {
  expect([[...base64ToUint8Array('+vv8/Q')], [...base64ToUint8Array('+vv8\n/Q==')]]).toEqual([
    [250, 251, 252, 253],
    [250, 251, 252, 253],
  ]);
});

test('rejects text that is not base64', () => {
  expect(() => base64ToUint8Array('a*b')).toThrow();
});
