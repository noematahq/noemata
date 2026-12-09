// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementBoxInput } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { BoxComponent } from './box_component.tsx';

afterEach(() => {
  cleanup();
});

/** Returns style rules that target the element's generated classes. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

function renderBox(props: Omit<ComponentProps<ElementBoxInput>, 'children'>) {
  render(
    <ChakraProvider value={system}>
      <BoxComponent {...props}>
        <span>content</span>
      </BoxComponent>
    </ChakraProvider>,
  );
  return screen.getByText('content').parentElement!;
}

describe('BoxComponent', () => {
  it('lets content overflow a fixed height when no overflow is authored', () => {
    const styles = stylesFor(renderBox({ padding: 'none', height: '12r' }));
    expect(styles).not.toContain('overflow-y');
  });

  it('scrolls content taller than the box with overflow scroll', () => {
    const styles = stylesFor(renderBox({ padding: 'none', height: '12r', overflow: 'scroll' }));
    expect(styles).toContain('overflow-y:auto');
    expect(styles).not.toContain('mask-image');
  });

  it('clips with overflow fade and fades only while the content overflows', () => {
    const fits = stylesFor(renderBox({ padding: 'none', maxHeight: '12r', overflow: 'fade' }));
    expect(fits).toContain('max-height');
    expect(fits).toContain('overflow-y:hidden');
    expect(fits).not.toContain('mask-image');

    cleanup();
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100);
    const overflowing = stylesFor(
      renderBox({ padding: 'none', maxHeight: '12r', overflow: 'fade' }),
    );
    expect(overflowing).toContain('mask-image:linear-gradient');
    vi.restoreAllMocks();
  });
});
