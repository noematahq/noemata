// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Box, ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementTextInput } from '@noemata/frames/shared/blocks/nodes/blocks/text/text_element.ts';
import { SingleLineContext } from '../single_line_context.tsx';
import { TextComponent } from './text_component.tsx';

afterEach(() => {
  cleanup();
});

/** The emotion rules targeting this element's hashed classes. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

/** Render the text inside a container with a heading's line height, like a panel title. */
function renderInHeading(props: ComponentProps<ElementTextInput>) {
  return render(
    <ChakraProvider value={system}>
      <Box textStyle="md">
        <TextComponent {...props} />
      </Box>
    </ChakraProvider>,
  );
}

describe('TextComponent', () => {
  it('sizes to its content with an auto width, and no wider than its parent', () => {
    renderInHeading({ text: 'Auto', width: 'auto' });

    const styles = stylesFor(screen.getByText('Auto'));
    expect(styles).toContain('width:fit-content');
    expect(styles).toContain('max-width:var(--chakra-sizes-full)');
  });

  it('fills the parent without a width, as a table cell does', () => {
    renderInHeading({ text: 'Cell' });

    expect(stylesFor(screen.getByText('Cell'))).not.toContain('fit-content');
  });

  it('applies the box props to the text element', () => {
    renderInHeading({
      text: 'Boxed',
      width: 'auto',
      maxWidth: '40c',
      padding: 'sm',
      backgroundColor: 'warning',
      border: true,
    });

    const styles = stylesFor(screen.getByText('Boxed'));
    expect(styles).toContain('max-width:');
    expect(styles).toContain('padding');
    expect(styles).toContain('background');
    expect(styles).toContain('box-shadow');
  });

  it('wraps by default and ellipsizes a line that white_space keeps from wrapping', () => {
    renderInHeading({ text: 'Wraps' });
    const wraps = stylesFor(screen.getByText('Wraps'));
    expect(wraps).not.toContain('text-overflow');

    renderInHeading({ text: 'Nowrap', whiteSpace: 'nowrap' });
    const nowrap = stylesFor(screen.getByText('Nowrap'));
    expect(nowrap).toContain('white-space:nowrap');
    expect(nowrap).toContain('overflow-x:hidden');
    expect(nowrap).toContain('text-overflow:ellipsis');

    renderInHeading({ text: 'Clip', whiteSpace: 'nowrap', textOverflow: 'clip' });
    expect(stylesFor(screen.getByText('Clip'))).toContain('text-overflow:clip');
  });

  it('keeps to one line and ellipsizes inside a single-line context unless white_space is authored', () => {
    render(
      <ChakraProvider value={system}>
        <SingleLineContext.Provider value={true}>
          <TextComponent text="Single" />
          <TextComponent text="Authored" whiteSpace="normal" />
        </SingleLineContext.Provider>
      </ChakraProvider>,
    );

    const single = stylesFor(screen.getByText('Single'));
    expect(single).toContain('white-space:nowrap');
    expect(single).toContain('text-overflow:ellipsis');
    expect(stylesFor(screen.getByText('Authored'))).not.toContain('text-overflow');
  });

  it('renders the icon on the authored side of the text, in a flex row at the text size', () => {
    renderInHeading({
      text: 'Before',
      size: 'sm',
      icon: { iconType: 'server', position: 'before' },
    });
    renderInHeading({
      text: 'After',
      size: 'sm',
      icon: { iconType: 'server', position: 'after' },
    });

    const box = (text: string) => screen.getByText(text).parentElement!;
    const slotIndex = (text: string) =>
      Array.from(box(text).children).findIndex((child) => child !== screen.getByText(text));
    expect(slotIndex('Before')).toBe(0);
    expect(slotIndex('After')).toBe(1);
    expect(box('Before').tagName).toBe('DIV');
    expect(stylesFor(box('Before'))).toContain('display:flex');
    expect(stylesFor(box('Before'))).toContain('gap:var(--chakra-spacing-xs)');
  });

  it('cuts a line off inside the label beside an icon', () => {
    renderInHeading({
      text: 'Label',
      size: 'sm',
      whiteSpace: 'nowrap',
      icon: { iconType: 'server', position: 'after' },
    });

    const label = stylesFor(screen.getByText('Label'));
    expect(label).toContain('text-overflow:ellipsis');
    expect(stylesFor(screen.getByText('Label').parentElement!)).not.toContain('text-overflow');
  });

  it('keeps a description outside the label, which ends its own line', () => {
    renderInHeading({
      text: 'Header',
      children: { description: <div data-testid="tooltip" /> },
    });

    const label = screen.getByText('Header');
    expect(label.contains(screen.getByTestId('tooltip'))).toBe(false);
    expect(label.parentElement!.contains(screen.getByTestId('tooltip'))).toBe(true);
    expect(stylesFor(label)).toContain('text-overflow:ellipsis');
    expect(label.parentElement!.tagName).toBe('DIV');
    expect(stylesFor(label.parentElement!)).toContain('display:flex');
  });

  it('renders an icon with an empty name as text alone', () => {
    const { container } = renderInHeading({
      text: 'No icon',
      size: 'sm',
      icon: { iconType: '', position: 'before' },
    });

    expect(container.querySelector('svg')).toBeNull();
  });

  it('gives a sized text the line height of its own size', () => {
    renderInHeading({ text: 'Page load p75', size: 'xs' });

    const styles = stylesFor(screen.getByText('Page load p75'));
    expect(styles).toContain('font-size:var(--chakra-font-sizes-xs)');
    expect(styles).toContain('line-height:1rem');
  });

  it('leaves an unsized text to inherit the font size and line height', () => {
    renderInHeading({ text: 'Latency' });

    const styles = stylesFor(screen.getByText('Latency'));
    expect(styles).not.toContain('font-size');
    expect(styles).not.toContain('line-height');
  });

  it('sizes the subtitle line with its own text style', () => {
    renderInHeading({ text: 'checkout', subtitle: 'Payment service' });

    const styles = stylesFor(screen.getByText('Payment service'));
    expect(styles).toContain('line-height:1rem');
    expect(styles).toContain('color:var(--chakra-colors-fg-muted)');
  });

  it('renders spans inline with their own weight and color', () => {
    renderInHeading({
      size: 'sm',
      color: 'muted',
      text: [
        { text: '$0.25', weight: 'bold', color: 'default' },
        { text: ' / day', color: 'muted' },
      ],
    });

    const strong = screen.getByText('$0.25');
    expect(strong.tagName).toBe('SPAN');
    expect(stylesFor(strong)).toContain('font-weight:var(--chakra-font-weights-bold)');
    // The `default` span takes no color of its own, so it shows the foreground
    // color it inherits rather than the block's `muted`.
    expect(stylesFor(strong)).not.toContain('color:');

    const line = strong.parentElement!;
    expect(line.textContent).toBe('$0.25 / day');
    expect(stylesFor(line.querySelectorAll('span')[1])).toContain(
      'color:var(--chakra-colors-fg-muted)',
    );
  });

  it('renders markup inside span text as literal text', () => {
    renderInHeading({
      size: 'sm',
      text: [{ text: '<strong>checkout</strong>', weight: 'bold' }],
    });

    expect(screen.getByText('<strong>checkout</strong>').tagName).toBe('SPAN');
    expect(document.querySelector('strong')).toBeNull();
  });

  it('lets a text in a flex row narrow below its longest word', () => {
    renderInHeading({ text: '{"enabled":["@frames/@noemata/detectors.workflows.json#a"]}' });

    const styles = stylesFor(screen.getByText(/enabled/));
    expect(styles).toContain('min-width:0;');
    expect(styles).not.toContain('flex');
  });

  it('grows a fill-width text into the free space of a flex row', () => {
    renderInHeading({ text: 'checkout', width: 'fill' });

    expect(stylesFor(screen.getByText('checkout'))).toMatch(/flex:1( |;)/);
  });
});
