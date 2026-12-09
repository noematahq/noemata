import { describe, it, expect } from 'vitest';
import {
  encodeFrameId,
  encodeFrameIdSegments,
  INHERITED_ROUTE_MARK,
  parseFrameId,
  splitFrameId,
} from './frame_id.ts';

describe('frame id codec', () => {
  it('round-trips an id through encode → split', () => {
    for (const id of ['services', 'services/checkout', 'a/b/c']) {
      expect(splitFrameId(encodeFrameId(id))).toEqual(id.split('/'));
    }
  });

  it('percent-encodes special characters within a segment and decodes them back', () => {
    const encoded = encodeFrameId('services/foo bar');
    expect(encoded).toBe('services/foo%20bar');
    expect(splitFrameId(encoded)).toEqual(['services', 'foo bar']);
  });

  it('keeps the / between segments literal', () => {
    expect(encodeFrameId('a/b')).toBe('a/b');
    expect(splitFrameId('a/b')).toEqual(['a', 'b']);
  });

  it('leaves @ literal (a valid path char) and round-trips it', () => {
    const encoded = encodeFrameId('users/d@e.com');
    expect(encoded).toBe('users/d@e.com');
    expect(splitFrameId(encoded)).toEqual(['users', 'd@e.com']);
  });

  it('still encodes braces (in the WHATWG path percent-encode set)', () => {
    const encoded = encodeFrameId('a/{b}');
    expect(encoded).toBe('a/%7Bb%7D');
    expect(splitFrameId(encoded)).toEqual(['a', '{b}']);
  });

  // `FrameStore.revision$` decodes synchronously, outside the observable, so a
  // throw here escapes the resolve error handling and breaks the render instead
  // of reporting a frame that doesn't exist.
  it('keeps a segment with a malformed escape instead of throwing', () => {
    expect(splitFrameId('services/100%discount')).toEqual(['services', '100%discount']);
    expect(splitFrameId('a/%/b')).toEqual(['a', '%', 'b']);
  });

  it('writes the inherited-route separator literally and a `+` value encoded', () => {
    const encoded = encodeFrameIdSegments(['services', '+', INHERITED_ROUTE_MARK, 'logs']);
    expect(encoded).toBe('services/%2B/+/logs');
    expect(parseFrameId(encoded)).toEqual(['services', '+', INHERITED_ROUTE_MARK, 'logs']);
  });

  it('round-trips a segment value that itself contains slashes', () => {
    const segments = ['services', 'frontend', 'operations', 'GET /api/products'];
    const encoded = encodeFrameIdSegments(segments);
    expect(encoded).toBe('services/frontend/operations/GET%20%2Fapi%2Fproducts');
    expect(splitFrameId(encoded)).toEqual(segments);
  });
});
