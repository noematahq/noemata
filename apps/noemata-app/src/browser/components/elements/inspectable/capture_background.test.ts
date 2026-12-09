// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCaptureBackground } from './capture_background.ts';

/** `<html><body>[chain…]` from the given inline `background-color` values. */
function mount(...backgrounds: Array<string | undefined>): HTMLElement {
  let parent: HTMLElement = document.body;
  for (const background of backgrounds) {
    const node = document.createElement('div');
    if (background !== undefined) {
      node.style.backgroundColor = background;
    }
    parent.append(node);
    parent = node;
  }
  return parent;
}

afterEach(() => {
  document.body.replaceChildren();
  document.body.removeAttribute('style');
});

describe('resolveCaptureBackground', () => {
  it("takes the element's own background when it paints one", () => {
    expect(resolveCaptureBackground(mount('rgb(1, 2, 3)'))).toBe('rgb(1, 2, 3)');
  });

  it('walks up to the nearest painted ancestor past transparent wrappers', () => {
    expect(resolveCaptureBackground(mount('rgb(9, 9, 9)', undefined, undefined))).toBe(
      'rgb(9, 9, 9)',
    );
  });

  it('reaches the body when nothing between it and the element paints', () => {
    document.body.style.backgroundColor = 'rgb(20, 20, 20)';
    expect(resolveCaptureBackground(mount(undefined, undefined))).toBe('rgb(20, 20, 20)');
  });

  it('is undefined when nothing paints, leaving the capture transparent', () => {
    expect(resolveCaptureBackground(mount(undefined))).toBeUndefined();
  });
});
