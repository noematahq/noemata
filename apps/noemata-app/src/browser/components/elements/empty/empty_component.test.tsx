// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementEmptyInput } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import { EmptyComponent } from './empty_component.tsx';

afterEach(() => {
  cleanup();
});

/**
 * The message and call-to-action every viz block's empty state used to render
 * for itself, now rendered once here. A viz component only places this in the
 * box its chart would have filled, so what those still test is that they render
 * what they were handed — not what the empty state says.
 */
function renderEmpty(props: ComponentProps<ElementEmptyInput>) {
  return render(
    <ChakraProvider value={defaultSystem}>
      <EmptyComponent {...props} />
    </ChakraProvider>,
  );
}

describe('EmptyComponent', () => {
  it('renders the resolved message', () => {
    const { getByTestId, getByText } = renderEmpty({ message: 'No rows' });

    expect(getByTestId('block-empty')).toBeTruthy();
    expect(getByText('No rows')).toBeTruthy();
  });

  it('renders the call-to-action under the message', () => {
    const { getByText } = renderEmpty({
      message: 'No other logs from this service within ±2 minutes.',
      children: { block: <a href="/docs">Setup docs</a> },
    });

    expect(getByText('No other logs from this service within ±2 minutes.')).toBeTruthy();
    expect(getByText('Setup docs')).toBeTruthy();
  });
});
