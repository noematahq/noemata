import { describe, it, expect } from 'vitest';
import {
  formatDynamicSegment,
  parseDynamicSegment,
  substituteRouteParams,
} from './route_segment.ts';

describe('parseDynamicSegment', () => {
  it('returns the param name for a whole-segment brace group', () => {
    expect(parseDynamicSegment('{ServiceName}')).toBe('ServiceName');
    expect(parseDynamicSegment('{TraceId}')).toBe('TraceId');
  });

  it('returns null for a static segment', () => {
    expect(parseDynamicSegment('services')).toBeNull();
    expect(parseDynamicSegment('trace')).toBeNull();
  });

  it('rejects partial / malformed brace groups (whole-segment only)', () => {
    expect(parseDynamicSegment('trace-{Id}')).toBeNull();
    expect(parseDynamicSegment('{Id}x')).toBeNull();
    expect(parseDynamicSegment('{}')).toBeNull();
    expect(parseDynamicSegment('{a}{b}')).toBeNull();
    expect(parseDynamicSegment('{')).toBeNull();
    expect(parseDynamicSegment('Id}')).toBeNull();
  });

  it('round-trips with formatDynamicSegment', () => {
    for (const name of ['ServiceName', 'TraceId', 'x']) {
      expect(parseDynamicSegment(formatDynamicSegment(name))).toBe(name);
    }
  });
});

describe('formatDynamicSegment', () => {
  it('wraps a param name in braces', () => {
    expect(formatDynamicSegment('ServiceName')).toBe('{ServiceName}');
  });
});

describe('substituteRouteParams', () => {
  it('replaces dynamic segments with their values, keeping a `/` inside one value', () => {
    expect(
      substituteRouteParams('services/{ServiceName}/ops', { ServiceName: 'GET /api' }),
    ).toEqual(['services', 'GET /api', 'ops']);
    expect(substituteRouteParams('', {})).toEqual([]);
  });

  it('returns null when a dynamic segment has no value', () => {
    expect(substituteRouteParams('services/{ServiceName}', {})).toBeNull();
  });
});
