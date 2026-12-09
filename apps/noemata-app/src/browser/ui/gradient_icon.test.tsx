// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { LuFolderCode } from 'react-icons/lu';
import { system } from '@noemata/ui';
import { GradientIcon } from './gradient_icon.tsx';

afterEach(() => {
  cleanup();
});

function renderIcon(active?: boolean) {
  const { container } = render(
    <ChakraProvider value={system}>
      <GradientIcon {...(active === undefined ? {} : { active })}>
        <LuFolderCode />
      </GradientIcon>
    </ChakraProvider>,
  );
  return container;
}

describe('GradientIcon', () => {
  test('stacks a fill copy beneath the caller’s own icon', () => {
    // `LuFolderCode` declares its folder after the chevrons it encloses, so
    // filling in place would paint the folder body over them. The fill is a
    // separate copy underneath instead, leaving every stroke above every fill.
    const container = renderIcon();
    const glyphs = container.querySelectorAll('svg:not([aria-hidden="true"]), svg[viewBox]');
    const icons = [...glyphs].filter((svg) => svg.getAttribute('viewBox') === '0 0 24 24');

    expect(icons).toHaveLength(2);
    // The fill copy comes first, so the untouched one paints on top of it.
    expect(icons[0]!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(icons[1]!.closest('[aria-hidden="true"]')).toBeNull();
  });

  test('positions both layers, so document order decides which paints on top', () => {
    // A positioned element paints above a static one whatever the order, so a
    // static stroke layer would end up under the absolute fill layer.
    const container = renderIcon();
    const wrapper = container.firstElementChild!;
    const icons = [...container.querySelectorAll('svg[viewBox="0 0 24 24"]')];

    // Each icon sits in its own positioned layer. Checking the layer is not
    // the wrapper matters: without a layer of its own the stroked icon's
    // parent is the wrapper, which is `relative` too, so reading the position
    // alone would report the broken arrangement as correct.
    const layers = icons.map((svg) => svg.parentElement!);
    expect(layers.map((l) => l === wrapper)).toEqual([false, false]);
    expect(layers.map((l) => getComputedStyle(l).position)).toEqual(['absolute', 'relative']);
  });

  test('defines the gradient once, and both copies draw the same glyph', () => {
    const container = renderIcon();
    const gradients = container.querySelectorAll('linearGradient');
    expect(gradients).toHaveLength(1);

    const paths = [...container.querySelectorAll('svg[viewBox="0 0 24 24"]')].map((svg) =>
      [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d')),
    );
    expect(paths[0]).toEqual(paths[1]);
  });
});
