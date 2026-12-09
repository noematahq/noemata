// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { PublishConflictActions } from './publish_conflict_actions.tsx';
import type { ConflictSide } from './publish_types.ts';

afterEach(() => {
  cleanup();
});

/** Renders the actions and returns the text and disabled state of each button. */
function buttonsWhile(resolving: ConflictSide | null) {
  render(
    <ChakraProvider value={defaultSystem}>
      <PublishConflictActions
        path="a.md"
        onResolve={() => {}}
        disabled={false}
        resolving={resolving}
      />
    </ChakraProvider>,
  );
  const buttons = screen.getAllByRole<HTMLButtonElement>('button').map((button) => ({
    text: button.textContent,
    disabled: button.disabled,
  }));
  cleanup();
  return buttons;
}

describe('PublishConflictActions', () => {
  it('shows a spinner on the side being written and disables the other side', () => {
    expect({ idle: buttonsWhile(null), theirs: buttonsWhile('theirs') }).toEqual({
      idle: [
        { text: 'Keep mine', disabled: false },
        { text: 'Take theirs', disabled: false },
      ],
      theirs: [
        { text: 'Keep mine', disabled: true },
        { text: 'Taking…', disabled: true },
      ],
    });
  });
});
