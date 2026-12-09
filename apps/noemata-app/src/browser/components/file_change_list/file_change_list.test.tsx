// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { FileChangeList, type FileChange } from './file_change_list.tsx';

afterEach(() => {
  cleanup();
});

const CHANGES: FileChange[] = Array.from({ length: 60 }, (_, index) => ({
  path: `@frames/file_${String(index).padStart(2, '0')}.md`,
  kind: 'modified',
}));

function renderList(openPath: string | null) {
  render(
    <ChakraProvider value={defaultSystem}>
      <FileChangeList
        changes={CHANGES}
        size="md"
        openPath={openPath}
        onOpen={() => {}}
        renderDiff={() => null}
        renderActions={() => null}
      />
    </ChakraProvider>,
  );
}

/** The number of rows and the text of the show-more button and caption. */
function shownState() {
  const button = screen.queryByRole('button', { name: /^Show \d+ more$/ });
  return {
    rows: document.querySelectorAll('[data-part="item"]').length,
    button: button?.textContent ?? null,
    caption: screen.queryByText(/ shown$/)?.textContent ?? null,
  };
}

describe('FileChangeList', () => {
  it('shows 25 rows and adds 25 more per click', () => {
    renderList(null);
    const states = [shownState()];
    fireEvent.click(screen.getByRole('button', { name: 'Show 25 more' }));
    states.push(shownState());
    fireEvent.click(screen.getByRole('button', { name: 'Show 10 more' }));
    states.push(shownState());
    expect(states).toEqual([
      { rows: 25, button: 'Show 25 more', caption: '25 of 60 shown' },
      { rows: 50, button: 'Show 10 more', caption: '50 of 60 shown' },
      { rows: 60, button: null, caption: null },
    ]);
  });

  it('shows the rows up to the open row when it is past the first 25', () => {
    renderList('@frames/file_40.md');
    expect(shownState()).toEqual({ rows: 41, button: 'Show 19 more', caption: '41 of 60 shown' });
  });
});
