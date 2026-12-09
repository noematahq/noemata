// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementButton } from '@noemata/frames/shared/blocks/nodes/blocks/button/button_element.ts';
import { TintedSurfaceContext, type TintedSurface } from '../tinted_surface.ts';
import { ButtonComponent } from './button_component.tsx';

type ButtonProps = ComponentProps<ElementButton['@element/button']>;

afterEach(() => {
  cleanup();
});

const BUTTON: ButtonProps = {
  title: 'Resume',
  size: 'sm',
  variant: 'primary',
  color: 'default',
  disabled: false,
  busy: false,
  onClick: () => {},
  ariaHasPopup: 'dialog',
  ariaExpanded: false,
  children: [],
};

/** Renders the button and returns the text of the Emotion rules for its class. */
function renderButtonCSS(props: Partial<ButtonProps>, surface: TintedSurface | null): string {
  render(
    <ChakraProvider value={system}>
      <TintedSurfaceContext.Provider value={surface}>
        <ButtonComponent {...BUTTON} {...props} />
      </TintedSurfaceContext.Provider>
    </ChakraProvider>,
  );
  const cssClass = [...screen.getByRole('button').classList].find((name) =>
    name.startsWith('css-'),
  );
  return [...document.querySelectorAll('style')]
    .map((style) => style.textContent)
    .join('')
    .split('}')
    .filter((rule) => cssClass !== undefined && rule.includes(`.${cssClass}`))
    .join('}');
}

describe('@element/button', () => {
  it('a link button is as tall as its text and colors its underline', () => {
    const css = renderButtonCSS({ variant: 'link', color: 'muted' }, null);
    expect(css).toContain('height:auto');
    expect(css).toContain('--link-color:var(--chakra-colors-fg-muted)');
  });

  it('gives a button of a size the text style of that size', () => {
    const css = renderButtonCSS({ size: 'md' }, null);
    expect(css).toContain('font-size:var(--chakra-font-sizes-md)');
  });

  it('uses the brand fill on an untinted surface', () => {
    const css = renderButtonCSS({}, null);
    expect(css).toContain('--chakra-colors-color-palette-600:var(--chakra-colors-brand-600)');
    expect(css).toContain('background-color:var(--chakra-colors-brand-600)');
  });

  it('takes the palette and fill of a tinted surface', () => {
    const css = renderButtonCSS({}, { colorPalette: 'orange', fill: 'subtle' });
    expect(css).toContain('--chakra-colors-color-palette-solid:var(--chakra-colors-orange-solid)');
    expect(css).toContain('background-color:var(--chakra-colors-color-palette-solid)');
  });

  it('keeps an authored background on a tinted surface', () => {
    const css = renderButtonCSS(
      { background: 'error' },
      { colorPalette: 'orange', fill: 'subtle' },
    );
    expect(css).toContain('background:var(--chakra-colors-bg-error)');
    expect(css).not.toContain('orange');
  });
});
