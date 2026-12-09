// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useContext, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { TimelineItem } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { LinkAnchorContext } from '../link/link_anchor_context.tsx';
import { LINK_OVERLAY_ATTR } from '../util/stretched_link.ts';
import type { RailHoverTarget } from './timeline_rail_hover.ts';
import { useRailLinks } from './timeline_rail_links.tsx';

afterEach(() => {
  cleanup();
});

const ITEMS: TimelineItem[] = ['a', 'b', 'c'].map((label, index) => ({
  index,
  t: index,
  label,
  severity: 'info',
}));

/** Applies the host's anchor props, as `@element/link` does. */
function Anchor({ label }: { label: string }) {
  return (
    <a href={`/events/${label}`} {...useContext(LinkAnchorContext)}>
      {label}
    </a>
  );
}

const anchor = (label: string) => <Anchor key={label} label={label} />;

function Band({
  links,
  onItemClick,
}: {
  links: ReactNode[];
  onItemClick?: (item: TimelineItem) => void;
}) {
  const [hovered, setHovered] = useState<RailHoverTarget | null>(null);
  const rail = useRailLinks({
    links,
    items: ITEMS,
    hovered,
    pick: setHovered,
    onItemClick,
    ariaHasPopup: 'dialog',
    label: 'Timeline events',
  })!;
  const { cursor: _cursor, ...bandProps } = rail.bandProps;
  return <div {...bandProps}>{rail.anchors}</div>;
}

/** The band's tab stops and stretched anchor, by event label. */
function strip(band: HTMLElement) {
  const anchors = [...band.querySelectorAll('a')];
  return {
    tabStops: [
      ...(band.tabIndex === 0 ? ['band'] : []),
      ...anchors.filter((a) => a.tabIndex === 0).map((a) => a.textContent),
    ],
    stretched: anchors
      .filter((a) => a.closest(`[${LINK_OVERLAY_ATTR}]`) !== null)
      .map((a) => a.textContent),
    focused:
      document.activeElement === band
        ? 'band'
        : band.contains(document.activeElement)
          ? document.activeElement!.textContent
          : null,
  };
}

describe('useRailLinks', () => {
  it('mounts every anchor, keeps one tab stop, and moves it with the arrow keys', () => {
    const { getByRole, getAllByRole } = render(<Band links={ITEMS.map((i) => anchor(i.label))} />);
    const band = getByRole('group', { name: 'Timeline events' });
    expect(getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/events/a',
      '/events/b',
      '/events/c',
    ]);
    expect(strip(band)).toEqual({ tabStops: ['a'], stretched: [], focused: null });

    act(() => getAllByRole('link')[0].focus());
    expect(strip(band)).toEqual({ tabStops: ['a'], stretched: ['a'], focused: 'a' });

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(strip(band)).toEqual({ tabStops: ['b'], stretched: ['b'], focused: 'b' });

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(strip(band)).toEqual({ tabStops: ['a'], stretched: ['a'], focused: 'a' });
    // A plain link strip leaves every click to the anchor.
    expect(getAllByRole('link')[0].getAttribute('aria-haspopup')).toBeNull();
  });

  it('opens the triggerable on an unmodified click of a peek anchor and follows the link otherwise', () => {
    const onItemClick = vi.fn();
    const { getAllByRole } = render(
      <Band links={ITEMS.map((i) => anchor(i.label))} onItemClick={onItemClick} />,
    );
    const b = getAllByRole('link')[1];
    // `fireEvent` returns false when a handler cancelled the event.
    const outcome = (init: MouseEventInit) => ({
      navigates: fireEvent.click(b, init),
      opened: onItemClick.mock.calls.splice(0).map(([item]) => (item as TimelineItem).label),
    });

    expect({ plain: outcome({}), meta: outcome({ metaKey: true }) }).toEqual({
      plain: { navigates: false, opened: ['b'] },
      meta: { navigates: true, opened: [] },
    });
    expect(b.getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('opens the triggerable for a peek event whose link target is empty', () => {
    const onItemClick = vi.fn();
    // `@element/link` renders its children without an anchor for an empty target.
    const links = [anchor('a'), <span key="b">b</span>, anchor('c')];
    const { getByRole, getAllByRole } = render(<Band links={links} onItemClick={onItemClick} />);
    const band = getByRole('group', { name: 'Timeline events' });
    const opened = () => onItemClick.mock.calls.splice(0).map(([item]) => item.label);

    act(() => getAllByRole('link')[0].focus());
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    // The band holds focus and the tab stop for the event without an anchor.
    expect(strip(band)).toEqual({ tabStops: ['band'], stretched: [], focused: 'band' });

    fireEvent.keyDown(band, { key: 'Enter' });
    expect(opened()).toEqual(['b']);
    fireEvent.click(band);
    expect(opened()).toEqual(['b']);

    fireEvent.keyDown(band, { key: 'ArrowRight' });
    expect(strip(band)).toEqual({ tabStops: ['c'], stretched: ['c'], focused: 'c' });
  });
});
