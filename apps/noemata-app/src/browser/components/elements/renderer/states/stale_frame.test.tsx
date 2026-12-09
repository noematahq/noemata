// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { StaleFrame } from './stale_frame.tsx';

afterEach(() => {
  cleanup();
});

describe('StaleFrame', () => {
  it('marks the frame as boxed only while an overlay shows', () => {
    // The overlay wrapper must preserve the parent's grid columns.
    const { container, rerender } = render(
      <StaleFrame overlay={null}>
        <span>content</span>
      </StaleFrame>,
    );
    const frame = () => container.firstElementChild!;
    expect(frame().hasAttribute('data-stale-overlay')).toBe(false);
    expect(frame().getAttribute('style')).toContain('display: contents');

    rerender(
      <StaleFrame overlay={<span>loading</span>}>
        <span>content</span>
      </StaleFrame>,
    );
    expect(frame().hasAttribute('data-stale-overlay')).toBe(true);
  });
});
