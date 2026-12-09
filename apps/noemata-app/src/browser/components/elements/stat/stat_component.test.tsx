// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementStatInput } from '@noemata/frames/shared/blocks/nodes/blocks/stat/stat_element.ts';
import { StatComponent } from './stat_component.tsx';

afterEach(() => {
  cleanup();
});

function renderStat(props: ComponentProps<ElementStatInput>) {
  const allProps: ComponentProps<ElementStatInput> = props;
  return render(
    <ChakraProvider value={defaultSystem}>
      <StatComponent {...allProps} />
    </ChakraProvider>,
  );
}

/**
 * The emotion rules targeting this element's hashed classes. Semantic
 * color tokens only manifest as generated CSS, so assertions go through
 * the stylesheet (same technique as `panel_component.test.tsx`).
 */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

describe('StatComponent', () => {
  it('truncates the value rather than clipping it mid-digit', () => {
    // A clipped number reads as a different, entirely plausible value
    // ("$614.69" as "$614"), so the tile must mark the cut.
    renderStat({ value: 614.69, format: { currency: 'USD' } });

    expect(stylesFor(screen.getByText('$614.69'))).toContain('text-overflow:ellipsis');
  });

  it('renders a relative (percent) delta by default', () => {
    renderStat({ value: 8420, background: { value: 7100 } });

    expect(screen.getByText('+18.6%')).toBeDefined();
  });

  it('renders the label next to the delta', () => {
    renderStat({ value: 8420, label: 'vs 1 week ago', background: { value: 7100 } });

    expect(screen.getByText('+18.6%')).toBeDefined();
    expect(screen.getByText('vs 1 week ago')).toBeDefined();
  });

  it('renders the label alone when the delta is not computable', () => {
    renderStat({ value: 8420, label: 'vs 1 week ago', background: { value: null } });

    expect(screen.getByText('vs 1 week ago')).toBeDefined();
    expect(screen.queryByText('+18.6%')).toBeNull();
  });

  it('formats an absolute delta with the stat format', () => {
    renderStat({
      value: 1240,
      format: { duration: { input: 'milliseconds', output: 'auto' } },
      background: { value: 1100, delta: 'absolute' },
    });

    expect(screen.getByText('+140ms')).toBeDefined();
  });

  it('renders a negative absolute delta with the typographic minus', () => {
    renderStat({
      value: 1100,
      format: { duration: { input: 'milliseconds', output: 'auto' } },
      background: { value: 1240, delta: 'absolute' },
    });

    expect(screen.getByText('−140ms')).toBeDefined();
  });

  it('falls back to the default number format for an absolute delta', () => {
    renderStat({ value: 8420, background: { value: 7100, delta: 'absolute' } });

    expect(screen.getByText('+1.32K')).toBeDefined();
  });

  it('computes an absolute delta against a zero background (no ±∞%)', () => {
    renderStat({ value: 42, background: { value: 0, delta: 'absolute' } });

    expect(screen.getByText('+42')).toBeDefined();
  });

  it('shows no relative delta against a zero background', () => {
    renderStat({ value: 42, background: { value: 0 } });

    expect(screen.getByText('42')).toBeDefined();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it('tones the value with the semantic color token', () => {
    renderStat({ value: 42, color: 'error' });

    const css = stylesFor(screen.getByText('42'));
    expect(css).toContain('var(--chakra-colors-fg-error)');
  });

  it('leaves the value untinted without a color', () => {
    renderStat({ value: 42 });

    expect(stylesFor(screen.getByText('42'))).not.toContain('--chakra-colors-fg-');
  });

  it("maps the 'default' tone to the inherited foreground (no token)", () => {
    renderStat({ value: 42, color: 'default' });

    expect(stylesFor(screen.getByText('42'))).not.toContain('--chakra-colors-fg-');
  });

  it('renders the authored empty state when the value is null', () => {
    renderStat({
      value: null,
      children: { empty: <a href="/docs">Install the collector</a> },
    });

    // The empty state replaces the value; its message is `@element/empty`'s.
    expect(screen.getByText('Install the collector')).toBeDefined();
    expect(screen.queryByText('—')).toBeNull();
  });

  it('renders the empty state for a non-finite aggregate (NaN)', () => {
    renderStat({ value: NaN, children: { empty: <span>No requests in this window</span> } });

    expect(screen.getByText('No requests in this window')).toBeDefined();
    expect(screen.queryByText('—')).toBeNull();
  });

  it('keeps the "—" placeholder when the reducer handed it no empty state', () => {
    renderStat({ value: null });

    expect(screen.getByText('—')).toBeDefined();
    expect(screen.queryByTestId('block-empty')).toBeNull();
  });

  it('renders the value normally when it resolves', () => {
    renderStat({ value: 42 });

    expect(screen.getByText('42')).toBeDefined();
    expect(screen.queryByTestId('block-empty')).toBeNull();
  });
});
