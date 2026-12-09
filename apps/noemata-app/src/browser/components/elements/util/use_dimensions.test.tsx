// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useEffect } from 'react';
import { useDimensions, type MeasuredRef } from './use_dimensions.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Probe({ onRef }: { onRef: (ref: MeasuredRef<HTMLDivElement>) => void }) {
  const { ref } = useDimensions<HTMLDivElement>();
  useEffect(() => {
    onRef(ref);
  }, [ref, onRef]);
  return <div ref={ref} />;
}

describe('useDimensions', () => {
  it('holds the attached element in current without a React ref warning', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let ref: MeasuredRef<HTMLDivElement> | null = null;
    const { unmount } = render(
      <Probe
        onRef={(attached) => {
          ref = attached;
        }}
      />,
    );
    const mounted = ref!.current;
    unmount();
    expect({
      mounted: mounted?.tagName,
      unmounted: ref!.current,
      errors: error.mock.calls.map((call) => String(call[0])),
    }).toEqual({ mounted: 'DIV', unmounted: null, errors: [] });
  });
});
