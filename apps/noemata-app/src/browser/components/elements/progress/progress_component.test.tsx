// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import { ProgressComponent } from './progress_component.tsx';

afterEach(() => {
  cleanup();
});

function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

function renderProgress() {
  const { container } = render(
    <ChakraProvider value={system}>
      <ProgressComponent
        value={0.5}
        color="muted"
        size="sm"
        prepend="Failing workflows"
        append="12 of 277"
      />
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  if (!root) {
    throw new Error('progress not rendered');
  }
  return root;
}

describe('ProgressComponent', () => {
  it('keeps the bar at least 1.5rem wide and lets the label columns shrink to zero', () => {
    expect(stylesFor(renderProgress())).toContain(
      'grid-template-columns:minmax(0, max-content) minmax(1.5rem, 1fr) minmax(0, max-content)',
    );
  });

  it('truncates both labels with an ellipsis', () => {
    const root = renderProgress();
    const labels = [root.children[0], root.children[2]].map((label) => stylesFor(label!));
    for (const css of labels) {
      expect(css).toContain('text-overflow:ellipsis');
      expect(css).toContain('white-space:nowrap');
      expect(css).toContain('overflow:hidden');
    }
  });

  it('keeps each label on a full 16px line box, untrimmed', () => {
    const root = renderProgress();
    const labels = [root.children[0], root.children[2]].map((label) => stylesFor(label!));
    for (const css of labels) {
      expect(css).toContain('line-height:var(--chakra-line-heights-short)');
      expect(css).not.toContain('text-box');
    }
  });
});
