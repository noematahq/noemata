// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { useHashScroll } from './use_hash_scroll.ts';

const location = vi.hoisted(() => ({ pathname: '/@frames/docs/page.md', hash: '' }));
vi.mock('@tanstack/react-router', () => ({
  useLocation: <T,>({ select }: { select: (value: typeof location) => T }) => select(location),
}));

function Prose({ headings, enabled = true }: { headings: readonly string[]; enabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useHashScroll(ref, enabled);
  return (
    <div ref={ref}>
      {headings.map((id) => (
        <h2 key={id} id={id} />
      ))}
    </div>
  );
}

/** The id of every element `scrollIntoView` was called on, in call order. */
let scrolled: string[] = [];

/** Lets pending `MutationObserver` callbacks run. */
const flushObservers = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  scrolled = [];
  // jsdom has no `scrollIntoView`; the stub is removed after each test.
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
});

afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe('useHashScroll', () => {
  it('scrolls to a heading that is already rendered', () => {
    location.hash = 'estimates';
    render(<Prose headings={['overview', 'estimates']} />);
    expect(scrolled).toEqual(['estimates']);
  });

  it('scrolls once to a heading that renders after the hook runs', async () => {
    location.hash = 'estimates';
    const { rerender } = render(<Prose headings={[]} />);
    expect(scrolled).toEqual([]);

    rerender(<Prose headings={['estimates']} />);
    await waitFor(() => expect(scrolled).toEqual(['estimates']));

    rerender(<Prose headings={['estimates', 'more']} />);
    await flushObservers();
    expect(scrolled).toEqual(['estimates']);
  });

  it('decodes a percent-encoded hash', () => {
    location.hash = encodeURIComponent('größe--kosten');
    render(<Prose headings={['größe--kosten']} />);
    expect(scrolled).toEqual(['größe--kosten']);
  });

  it('scrolls only the first of several documents with a matching heading', async () => {
    location.hash = 'overview';
    const { rerender } = render(
      <>
        <Prose headings={['overview']} />
        <Prose headings={[]} />
      </>,
    );
    rerender(
      <>
        <Prose headings={['overview']} />
        <Prose headings={['overview']} />
      </>,
    );
    await flushObservers();
    expect(scrolled).toEqual(['overview']);
  });

  it('scrolls again after the document that scrolled unmounts and remounts', () => {
    location.hash = 'estimates';
    render(<Prose headings={['estimates']} />);
    cleanup();
    render(<Prose headings={['estimates']} />);
    expect(scrolled).toEqual(['estimates', 'estimates']);
  });

  it('stops waiting for the heading after user input', async () => {
    location.hash = 'estimates';
    const { rerender } = render(<Prose headings={[]} />);
    fireEvent.keyDown(window, { key: 'a' });

    rerender(<Prose headings={['estimates']} />);
    await flushObservers();
    expect(scrolled).toEqual([]);
  });

  it('does not scroll when disabled', () => {
    location.hash = 'estimates';
    render(<Prose headings={['estimates']} enabled={false} />);
    expect(scrolled).toEqual([]);
  });
});
