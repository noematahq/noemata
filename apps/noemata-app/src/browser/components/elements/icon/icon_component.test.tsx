// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementIconInput } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import { IconComponent } from './icon_component.tsx';

afterEach(() => {
  cleanup();
});

function renderIcon(props: Partial<ElementIconInput>) {
  return render(
    <ChakraProvider value={system}>
      <IconComponent
        {...({ size: 'md', color: 'default', ...props } as ComponentProps<ElementIconInput>)}
      />
    </ChakraProvider>,
  );
}

describe('@element/icon', () => {
  // The icon set loads as a lazy chunk, so the glyph arrives a tick later.
  it('renders a glyph for a known name', async () => {
    const { container } = renderIcon({ iconType: 'circle' });
    await waitFor(() => {
      expect(container.querySelector('svg')).not.toBeNull();
    });
  });

  // An expressible `icon_type` resolves to `''` on rows with nothing to mark
  // (a service reporting no SDK language). A childless Chakra `Icon` throws,
  // so the component has to bail out before rendering one.
  it('renders nothing for an empty name', () => {
    const { container } = renderIcon({ iconType: '' });
    expect(container.innerHTML).toBe('');
  });
});

describe('@element/icon sizing', () => {
  // Chakra's `Icon` renders its child in place of itself, so the recipe's class
  // name and the label reach the glyph only when `DataIcon` forwards them.
  it('forwards the wrapper class name and label to the rendered glyph', async () => {
    const { container } = renderIcon({ iconType: 'circle', size: 'lg' });
    await waitFor(() => {
      expect(container.querySelector('svg')).not.toBeNull();
    });
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-label')).toBe('circle');
    expect(svg.getAttribute('class')).toContain('chakra-icon');
  });
});
