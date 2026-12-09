// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { PlotLegend } from './plot_legend.tsx';

afterEach(cleanup);

it('requests metadata when a legend menu opens and withholds pending filter actions', async () => {
  const onOpen = vi.fn();
  const actions = {
    onOnlyShow: vi.fn(),
    onHide: vi.fn(),
    onCopy: vi.fn(),
    onOpenChange: onOpen,
    filtersPending: true,
  };
  const ui = render(
    <ChakraProvider value={defaultSystem}>
      <PlotLegend
        entries={[{ label: 'web', text: 'web', color: 'red' }]}
        selected={null}
        onHover={() => {}}
        actions={actions}
        orientation="vertical"
      />
    </ChakraProvider>,
  );
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(ui.getByRole('button', { name: 'web' }));
  await waitFor(() => expect(ui.getByText('Loading filters…')).toBeDefined());
  expect(onOpen.mock.calls).toEqual([[true]]);
  expect(ui.queryByText('Filter to this value')).toBeNull();
  expect(ui.getByText('Only show this')).toBeDefined();
});
