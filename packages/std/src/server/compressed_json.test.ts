import { describe, expect, it } from 'vitest';
import { decodeCompressedJSON, encodeCompressedJSON } from './compressed_json.ts';

describe('compressed JSON', () => {
  it('round-trips a value through a base64 string', () => {
    const value = { documents: [{ fileName: 'frame.json', schema: { type: 'object' } }] };
    const encoded = encodeCompressedJSON(value);
    expect(encoded).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(decodeCompressedJSON(encoded)).toEqual(value);
  });
});
