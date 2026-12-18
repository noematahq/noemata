/**
 * Returns the element that scrolls the waterfall rows. A height-capped row box
 * is selected when it has vertical overflow. Otherwise, the nearest ancestor
 * with `overflow-y: auto` or `scroll` and vertical overflow is selected. This
 * skips auto-height panel bodies that grow with their content. If no element
 * overflows, the row box is returned.
 */
export function rowsScrollElement(rowBox: HTMLElement): HTMLElement {
  for (let el: HTMLElement | null = rowBox; el !== null; el = el.parentElement) {
    if (isScrolling(el)) {
      return el;
    }
  }
  return rowBox;
}

function isScrolling(el: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(el);
  return (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
}

/**
 * Returns the pixel offset from the top of the row list to the top of the
 * scrolling element's visible area. The offset is negative when the list starts
 * below the top of a scrolling ancestor.
 */
export function rowsScrollOffset(scrollElement: HTMLElement, list: HTMLElement): number {
  return scrollElement.getBoundingClientRect().top - list.getBoundingClientRect().top;
}
