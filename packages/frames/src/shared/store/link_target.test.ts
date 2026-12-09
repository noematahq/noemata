import { describe, expect, it } from 'vitest';
import {
  findMissingLinkParams,
  getLinkPlaceholders,
  parseLinkTarget,
  resolveFrameLinkTarget,
} from './link_target.ts';
import { encodeFrameIdSegments } from './frame_id.ts';

describe('parseLinkTarget', () => {
  it('splits static and placeholder segments', () => {
    expect(parseLinkTarget('service/{ServiceName}/traces/{TraceId}')).toEqual([
      { static: 'service' },
      { param: 'ServiceName' },
      { static: 'traces' },
      { param: 'TraceId' },
    ]);
  });

  it('treats a partial brace segment as static (whole-segment grammar)', () => {
    expect(parseLinkTarget('trace-{Id}')).toEqual([{ static: 'trace-{Id}' }]);
  });
});

describe('getLinkPlaceholders', () => {
  it('lists placeholder names in order', () => {
    expect(getLinkPlaceholders('service/{ServiceName}/traces/{TraceId}')).toEqual([
      'ServiceName',
      'TraceId',
    ]);
  });

  it('returns none for a fully static target', () => {
    expect(getLinkPlaceholders('services')).toEqual([]);
  });
});

describe('findMissingLinkParams', () => {
  it('reports placeholders with no provided key', () => {
    expect(
      findMissingLinkParams('service/{ServiceName}/traces/{TraceId}', ['ServiceName']),
    ).toEqual(['TraceId']);
  });

  it('allows extra keys (they become query params)', () => {
    expect(findMissingLinkParams('service/{ServiceName}', ['ServiceName', 'region'])).toEqual([]);
  });
});

describe('resolveFrameLinkTarget', () => {
  it('substitutes placeholders into segments and partitions the rest into query', () => {
    expect(
      resolveFrameLinkTarget('service/{ServiceName}/traces/{TraceId}', {
        ServiceName: 'checkout',
        TraceId: 'abc123',
        region: 'us-east',
      }),
    ).toEqual({
      segments: ['service', 'checkout', 'traces', 'abc123'],
      query: { region: 'us-east' },
    });
  });

  it('sends all params to the query when the target has no placeholders', () => {
    expect(resolveFrameLinkTarget('services', { region: 'us-east' })).toEqual({
      segments: ['services'],
      query: { region: 'us-east' },
    });
  });

  it('keeps a placeholder literal when its value is missing', () => {
    expect(resolveFrameLinkTarget('service/{ServiceName}')).toEqual({
      segments: ['service', '{ServiceName}'],
      query: {},
    });
  });

  it('keeps a literal `+` the inherited-route separator, and encodes a `+` value', () => {
    const { segments } = resolveFrameLinkTarget('services/{ServiceName}/+/detections', {
      ServiceName: '+',
    });
    expect(encodeFrameIdSegments(segments)).toBe('services/%2B/+/detections');
  });
});
