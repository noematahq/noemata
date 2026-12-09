// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementFragmentInput } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import { FragmentComponent } from './fragment_component.tsx';

afterEach(() => {
  cleanup();
});

function renderFragment(props: ComponentProps<ElementFragmentInput>) {
  return render(<FragmentComponent {...props} />);
}

describe('FragmentComponent', () => {
  it('renders array children in order', () => {
    const { container } = renderFragment({
      children: [<span key="a">one</span>, <span key="b">two</span>],
    });

    expect(container.textContent).toBe('onetwo');
  });

  it('renders record children in order', () => {
    const { container } = renderFragment({
      children: { first: <span key="a">one</span>, second: <span key="b">two</span> },
    });

    expect(container.textContent).toBe('onetwo');
  });

  it('renders a single child', () => {
    const { container } = renderFragment({ children: <span>only</span> });

    expect(container.textContent).toBe('only');
  });

  it('renders nothing without children', () => {
    const { container } = renderFragment({ children: null });

    expect(container.innerHTML).toBe('');
  });
});
