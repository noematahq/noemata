// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

// jsdom ships no layout, so its `Range` lacks these methods natively — they are
// only present if `test_setup.ts` ran via the project's `setupFiles`. Guards the
// wiring that keeps a leaked TipTap autofocus `coordsAtPos` from flaking the
// full unit run (see `test_setup.ts`).
describe('browser test setup', () => {
  it('polyfills jsdom Range layout measurement', () => {
    const range = document.createRange();
    expect(typeof range.getClientRects).toBe('function');
    expect(typeof range.getBoundingClientRect).toBe('function');
  });

  // The two cases below are a pair: the first mounts a root, the second asserts
  // the setup file's `afterEach(cleanup)` unmounted it. Without that hook the
  // roots of every test in the worker stay mounted and their scheduled work
  // wedges `act()` for later files (see `test_setup.ts`), and this second
  // assertion is what catches the hook going missing again.
  it('renders a React root into the document', () => {
    render(<div />);
    expect(document.body.childElementCount).toBe(1);
  });

  it('unmounts React Testing Library roots after each test', () => {
    expect(document.body.childElementCount).toBe(0);
  });
});
