// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementPlotInput } from '@noemata/frames/shared/blocks/nodes/blocks/plot/element_plot.ts';
import { PlotComponent } from './plot_component.tsx';

afterEach(() => {
  cleanup();
});

function renderPlot(props: ComponentProps<ElementPlotInput>) {
  return render(
    <ChakraProvider value={defaultSystem}>
      <PlotComponent {...props} />
    </ChakraProvider>,
  );
}

describe('PlotComponent (empty state)', () => {
  it('renders the empty state it was handed in place of the chart', () => {
    // The empty state arrives already built (message and CTA are
    // `@element/empty`'s); the component's job is to render it, not the chart.
    const { getByText } = renderPlot({
      marks: [],
      children: { empty: <span>Setup instrumentation</span> },
    });

    expect(getByText('Setup instrumentation')).toBeTruthy();
  });
});
