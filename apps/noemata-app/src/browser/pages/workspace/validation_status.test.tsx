// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { STORY_ERRORS } from './publish_story_data.ts';
import type { PublishIssue, PublishValidation } from './publish_types.ts';
import { ValidationStatus } from './validation_status.tsx';

afterEach(() => {
  cleanup();
});

/** Returns `count` schema errors with distinct messages. */
function errors(count: number): PublishIssue[] {
  return Array.from({ length: count }, (_, index) => ({
    ...STORY_ERRORS[0]!,
    message: `Error ${index + 1}`,
  }));
}

function status(validation: PublishValidation) {
  return (
    <ChakraProvider value={defaultSystem}>
      <ValidationStatus
        title="Schema validation"
        validation={validation}
        onCheck={() => {}}
        onCancel={null}
        disabledReason={null}
        onReveal={() => {}}
        onAttach={() => {}}
      />
    </ChakraProvider>
  );
}

/** Returns the messages of the listed findings. */
function listed(): string[] {
  return screen
    .queryAllByRole('button', { name: /^Add finding to chat: / })
    .map((button) => button.getAttribute('aria-label')!.replace('Add finding to chat: ', ''));
}

describe('ValidationStatus', () => {
  it('lists the first five findings under a summary, and the rest after Show more', () => {
    render(status({ checked: { issues: errors(7) } }));
    const preview = {
      summary: screen.queryByText('7 errors — fix the errors before you publish') !== null,
      listed: listed(),
    };
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect({ preview, all: listed() }).toEqual({
      preview: {
        summary: true,
        listed: ['Error 1', 'Error 2', 'Error 3', 'Error 4', 'Error 5'],
      },
      all: ['Error 1', 'Error 2', 'Error 3', 'Error 4', 'Error 5', 'Error 6', 'Error 7'],
    });
  });

  it('opens the findings again when a new run returns findings', () => {
    const { rerender } = render(status({ checked: { issues: errors(2) } }));
    fireEvent.click(screen.getByText('Schema validation'));
    const closed = screen.getByText('Schema validation').closest('[aria-expanded]');
    const collapsed = closed?.getAttribute('aria-expanded');
    rerender(status({ checked: { issues: errors(3) } }));
    expect({
      collapsed,
      reopened: closed?.getAttribute('aria-expanded'),
      listed: listed(),
    }).toEqual({
      collapsed: 'false',
      reopened: 'true',
      listed: ['Error 1', 'Error 2', 'Error 3'],
    });
  });
});
