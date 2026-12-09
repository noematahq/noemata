// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useRowOverflow } from './use_row_overflow.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ROW_WIDTH = 100;
const ITEM_WIDTH = 40;
const TRIGGER_WIDTH = 30;
const GAP = 10;

/**
 * happy-dom does not lay elements out, so every rect is zero. This stub returns
 * the `data-width` and `data-left` values that the strip assigns to its elements.
 */
function stubRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const width = Number(this.dataset.width ?? 0);
    const left = Number(this.dataset.left ?? 0);
    return new DOMRect(left, 0, width, 0);
  });
}

/** A strip that renders nothing for an empty item list, as the timeline chip row does. */
function Strip({ items }: { items: readonly string[] }) {
  const { rowRef, measureRef, measuring, shown } = useRowOverflow(items.join(','), items.length);
  if (items.length === 0) {
    return null;
  }
  return (
    <div>
      <div ref={rowRef} data-width={ROW_WIDTH} data-testid="row">
        {items.slice(0, shown).map((item) => (
          <span key={item}>{item}</span>
        ))}
        {shown < items.length && <button type="button">+{items.length - shown}</button>}
      </div>
      {measuring && (
        <div ref={measureRef}>
          {items.map((item, index) => (
            <span key={item} data-width={ITEM_WIDTH} data-left={index * (ITEM_WIDTH + GAP)} />
          ))}
          <span data-width={TRIGGER_WIDTH} data-left={items.length * (ITEM_WIDTH + GAP)} />
        </div>
      )}
    </div>
  );
}

const ITEMS = ['a', 'b', 'c', 'd'];

describe('useRowOverflow', () => {
  it('shows the items that fit beside the overflow trigger', () => {
    stubRects();
    render(<Strip items={ITEMS} />);

    expect(screen.getByTestId('row').textContent).toBe('a+3');
  });

  it('measures items that arrive after an empty first render', () => {
    stubRects();
    const { rerender } = render(<Strip items={[]} />);
    rerender(<Strip items={ITEMS} />);

    expect(screen.getByTestId('row').textContent).toBe('a+3');
  });
});
