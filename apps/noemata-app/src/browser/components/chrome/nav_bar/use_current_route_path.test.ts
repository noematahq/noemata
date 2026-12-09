import { describe, expect, it } from 'vitest';
import { routePathOf } from './use_current_route_path.ts';

describe('routePathOf', () => {
  it('takes the route path from a frames pathname', () => {
    expect(routePathOf('/@frames/services/checkout')).toEqual('services/checkout');
  });

  it('keeps a param value encoded, so its segment boundaries survive', () => {
    // The store owns the per-segment decode; decoding here would split
    // `GET/api/products` into three segments.
    expect(routePathOf('/@frames/services/GET%2Fapi%2Fproducts')).toEqual(
      'services/GET%2Fapi%2Fproducts',
    );
  });

  it('addresses no frame off the frames route, or at its root', () => {
    expect(routePathOf('/')).toBeNull();
    expect(routePathOf('/login')).toBeNull();
    // Both spellings of the frames root — the home page, where the rail pins
    // itself open (see `useNavBarPinned`).
    expect(routePathOf('/@frames')).toBeNull();
    expect(routePathOf('/@frames/')).toBeNull();
  });
});
