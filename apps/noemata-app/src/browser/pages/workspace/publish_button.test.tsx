// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { PublishButton } from './publish_button.tsx';

afterEach(() => {
  cleanup();
});

function buttonText(count: number, conflicts: number): string | null {
  render(
    <ChakraProvider value={defaultSystem}>
      <PublishButton count={count} conflicts={conflicts} onClick={() => {}} />
    </ChakraProvider>,
  );
  const text = screen.getByRole('button').textContent;
  cleanup();
  return text;
}

describe('PublishButton', () => {
  it('shows "Up to date" without a badge when changes and conflicts are zero', () => {
    expect({
      upToDate: buttonText(0, 0),
      changes: buttonText(3, 0),
      conflicts: buttonText(3, 1),
    }).toEqual({ upToDate: 'Up to date', changes: 'Publish3', conflicts: 'Publish3' });
  });
});
