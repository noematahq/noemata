// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { SelectableText } from './selectable_text.tsx';

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe('SelectableText', () => {
  it('passes a click to its row unless the click ends a selection in the text', () => {
    const onRowClick = vi.fn();
    render(
      <ChakraProvider value={defaultSystem}>
        <button type="button" onClick={onRowClick}>
          <SelectableText>index.page.json</SelectableText>
        </button>
      </ChakraProvider>,
    );
    const text = screen.getByText('index.page.json');

    fireEvent.click(text);
    expect(onRowClick).toHaveBeenCalledTimes(1);

    window.getSelection()?.selectAllChildren(text);
    fireEvent.click(text);
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });
});
