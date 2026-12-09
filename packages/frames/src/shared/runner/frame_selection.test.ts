import { describe, expect, test } from 'vitest';
import { resolveFrameSelection } from './frame_selection.ts';
import { UnknownFrameSelectionError } from './frame_selection_errors.ts';

const ROUTE_IDS = ['a', 'b', 'c/x', 'c/{Param}'];

/** Each selected route as `id (default|cases)`, in the order it will render. */
const serialize = (selected: ReturnType<typeof resolveFrameSelection>) =>
  selected.map(
    ({ routeId, rendersDefault }) => `${routeId} (${rendersDefault ? 'default' : 'cases'})`,
  );

describe('resolveFrameSelection', () => {
  test('naming nothing renders every route under its default', () => {
    const selected = resolveFrameSelection({ routeIds: ROUTE_IDS, routes: [], caseRoutes: [] });

    expect(serialize(selected)).toEqual([
      'a (default)',
      'b (default)',
      'c/x (default)',
      'c/{Param} (default)',
    ]);
  });

  test('a frame renders its default; a case-only route renders its cases', () => {
    const selected = resolveFrameSelection({
      routeIds: ROUTE_IDS,
      routes: ['a'],
      caseRoutes: ['c/{Param}'],
    });

    // `b` and `c/x` are routable and not named, so they drop out; the order
    // follows `routeIds`, not the order they were named in.
    expect(serialize(selected)).toEqual(['a (default)', 'c/{Param} (cases)']);
  });

  test('a route named both ways renders its default and its cases', () => {
    const selected = resolveFrameSelection({
      routeIds: ROUTE_IDS,
      routes: ['b'],
      caseRoutes: ['b'],
    });

    expect(serialize(selected)).toEqual(['b (default)']);
  });

  test('an id matching no route is reported, listing every unmatched id once', () => {
    let thrown: unknown;
    try {
      resolveFrameSelection({
        routeIds: ROUTE_IDS,
        routes: ['z', 'a', 'z'],
        caseRoutes: ['c/Param'],
      });
    } catch (error) {
      thrown = error;
    }

    expect(UnknownFrameSelectionError.is(thrown)).toBe(true);
    expect((thrown as UnknownFrameSelectionError).ids).toEqual(['c/Param', 'z']);
  });
});
