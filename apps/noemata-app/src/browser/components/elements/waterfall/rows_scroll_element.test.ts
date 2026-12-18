// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { rowsScrollElement } from './rows_scroll_element.ts';

afterEach(() => {
  document.body.replaceChildren();
});

type Heights = { scrollHeight: number; clientHeight: number };

function setHeights(el: HTMLElement, heights: Heights) {
  Object.defineProperties(el, {
    scrollHeight: { value: heights.scrollHeight },
    clientHeight: { value: heights.clientHeight },
  });
}

/**
 * Builds a page > panel body > row box layout. The page overflows, while the
 * panel body has `overflow: auto` and grows with its content.
 */
function layout(rowBoxHeights: Heights) {
  const page = document.createElement('div');
  page.id = 'page';
  page.style.overflowY = 'auto';
  setHeights(page, { scrollHeight: 20000, clientHeight: 800 });
  const card = document.createElement('div');
  card.id = 'panel-body';
  card.style.overflowY = 'auto';
  setHeights(card, { scrollHeight: 2100, clientHeight: 2100 });
  const rowBox = document.createElement('div');
  rowBox.id = 'row-box';
  rowBox.style.overflowY = 'auto';
  setHeights(rowBox, rowBoxHeights);
  card.append(rowBox);
  page.append(card);
  document.body.append(page);
  return { page, rowBox };
}

describe('rowsScrollElement', () => {
  it('selects the row box when it has vertical overflow', () => {
    const { rowBox } = layout({ scrollHeight: 2000, clientHeight: 400 });
    expect(rowsScrollElement(rowBox).id).toBe('row-box');
  });

  it('selects the overflowing page when the row box and panel body fit all rows', () => {
    const { rowBox } = layout({ scrollHeight: 2000, clientHeight: 2000 });
    expect(rowsScrollElement(rowBox).id).toBe('page');
  });

  it('selects the row box when no element overflows', () => {
    const { page, rowBox } = layout({ scrollHeight: 2000, clientHeight: 2000 });
    page.style.overflowY = 'visible';
    expect(rowsScrollElement(rowBox).id).toBe('row-box');
  });
});
