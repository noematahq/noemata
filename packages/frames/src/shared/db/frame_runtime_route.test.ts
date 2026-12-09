import { expect, test } from 'vitest';
import { frameRuntimeRoute } from './frame_runtime_route.ts';

test('takes the host route from the segments before `+`', () => {
  expect(
    [
      { routeId: 'services/{ServiceName}/+/hub', frameId: 'services/checkout/+/hub' },
      { routeId: '+/detections', frameId: '+/detections' },
      { routeId: 'services/{ServiceName}', frameId: 'services/checkout' },
    ].map(
      (route) => frameRuntimeRoute({ ...route, hostFrameId: '', viewSourceId: '' }).hostRouteId,
    ),
  ).toEqual(['services/{ServiceName}', '', 'services/{ServiceName}']);
});
