import { describe, expect, it } from 'vitest';
import type {
  ComposedEmitProps,
  ComposedEmitValue,
  ComposedLogEmit,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import { layerDetectionEmit } from './detection_emit_layering.ts';

describe('layerDetectionEmit resource attributes', () => {
  const commonLayering = {
    emit: { log: { event_name: 'noemata.alert' } } satisfies ComposedEmitProps,
    selected: {} as Record<string, ComposedEmitValue>,
    series: {} as Record<string, ComposedEmitValue>,
    logDefaults: (authored: ComposedLogEmit): ComposedLogEmit => authored,
  };

  it('layers detection, multi base, and child resource attributes, later layers winning', () => {
    const multiEmit: ComposedEmitProps = {
      multi: {
        resource_attributes: { 'k8s.pod.name': { sql: 'BasePod' } },
        events: [
          { log: { event_name: 'a' } },
          { log: { event_name: 'b', resource_attributes: { 'k8s.pod.name': { sql: 'Pod' } } } },
        ],
      },
    };
    const result = layerDetectionEmit({
      ...commonLayering,
      emit: multiEmit,
      detection: {
        resource_attributes: {
          'k8s.pod.uid': { sql: 'K8sPodUid' },
          'k8s.pod.name': { sql: 'K8sPodName' },
        },
      },
    });
    if (!('multi' in result)) {
      throw new Error('expected multi');
    }
    expect(
      result.multi.events.map((child) => 'log' in child && child.log.resource_attributes),
    ).toEqual([
      { 'k8s.pod.uid': { sql: 'K8sPodUid' }, 'k8s.pod.name': { sql: 'BasePod' } },
      { 'k8s.pod.uid': { sql: 'K8sPodUid' }, 'k8s.pod.name': { sql: 'Pod' } },
    ]);
  });

  it('leaves resource attributes unset when no layer authors them', () => {
    const result = layerDetectionEmit({ ...commonLayering, detection: {} });
    expect('log' in result && result.log.resource_attributes).toBeUndefined();
  });
});
