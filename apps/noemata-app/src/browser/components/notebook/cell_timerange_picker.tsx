import { Popover, Portal } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { LuClock } from 'react-icons/lu';
import { BUILTIN_DEFAULT_WINDOW } from '@noemata/frames/shared/blocks/nodes/seed_timerange.ts';
import { InvalidTimeBoundError } from '@noemata/std/timerange/timerange_errors.ts';
import type { TimeBound, Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import { formatTimerange } from '../elements/timerange/timerange_format.ts';
import { TimerangePickerPanel } from '../elements/timerange/timerange_picker_panel.tsx';
import { HeaderChip } from '../../ui/header_chip.tsx';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';

/**
 * The window the fence pins, resolved against now — or undefined when it pins
 * none. `from` alone is a window: an omitted `to` means `now`, exactly as the
 * cell binds it (`applyFenceContext` wraps the body in a `@block/context` whose
 * `timerange.to` defaults to `now`). Both bounds carry the authored `TimeBound`
 * grammar — date math (`now-7d`) as much as ISO — and are resolved by the same
 * resolver the engine uses, so the chip cannot disagree with the result beneath
 * it. A malformed bound reads as unpinned; the cell reports that error itself.
 */
function pinnedTimerange(from?: string, to?: string): Timerange | undefined {
  if (!from) {
    return undefined;
  }
  try {
    return resolveRelativeTimerange(from, to ?? 'now');
  } catch (error) {
    if (InvalidTimeBoundError.is(error)) {
      return undefined;
    }
    throw error;
  }
}

/**
 * The cell header's time-window control: a chip showing the window the cell
 * actually queries, opening the shared {@link TimerangePickerPanel} (quick
 * ranges + calendar). Applying pins an absolute window as ISO bounds; the chip's
 * clear (×) unpins it.
 *
 * Unpinned, the cell is not unbounded — the `frame` fence's route resolves a
 * `settings.default_timerange` (else the engine's built-in window), and that is
 * what the cell queries. The chip shows it as {@link HeaderChip}'s `inherited`
 * state so the control never contradicts the result beneath it, and the picker
 * opens on that window rather than an unrelated default.
 *
 * `readOnly` renders the same chip without its affordances (no picker, no
 * clear), for a notebook in view mode. It still resolves the inherited window,
 * because that is the point: a reader needs to see which window produced the
 * result, and an unpinned cell is exactly the case where showing nothing would
 * leave them guessing.
 */
export function CellTimerangePicker({
  frame,
  from,
  to,
  readOnly,
  onChange,
}: {
  /** The frame id the cell is bound to, whose route resolves the default. */
  frame?: string;
  from?: string;
  to?: string;
  /** Display the window without letting it be changed (view mode). */
  readOnly?: boolean;
  /** Pin (ISO bounds) or unpin (null) the cell's window. */
  onChange(range: { from: string; to: string } | null): void;
}) {
  const { frameStore } = useWorkspaceContext();
  const [open, setOpen] = useState(false);
  // The unpinned window is relative, so it is resolved against "now" at open
  // (an event) rather than in render, which must stay pure.
  const [defaultSeed, setDefaultSeed] = useState<Timerange | undefined>(undefined);
  // The frame's resolved default, tagged with the frame it came from: while a
  // newly-bound frame resolves, the previous frame's window must not be shown as
  // this cell's. A frame that declares none — or fails to resolve (a deleted or
  // mistyped fence, which the cell already reports on its own) — falls back to
  // the built-in rather than adding a second complaint.
  const [resolved, setResolved] = useState<{ frame: string; window: TimeBound } | null>(null);

  useEffect(() => {
    if (!frame) {
      return;
    }
    let active = true;
    const apply = (window: TimeBound) => {
      if (active) {
        setResolved({ frame, window });
      }
    };
    frameStore
      .resolveSettings(frame)
      .then((settings) => apply(settings.default_timerange?.from ?? BUILTIN_DEFAULT_WINDOW))
      .catch(() => apply(BUILTIN_DEFAULT_WINDOW));
    return () => {
      active = false;
    };
  }, [frame, frameStore]);

  const inheritedWindow =
    frame !== undefined && resolved?.frame === frame ? resolved.window : BUILTIN_DEFAULT_WINDOW;
  const pinned = pinnedTimerange(from, to);
  const label = formatTimerange(pinned ?? resolveRelativeTimerange(inheritedWindow, 'now'));
  const seed = pinned ?? defaultSeed;

  const handleOpen = () => {
    if (!pinned) {
      setDefaultSeed(resolveRelativeTimerange(inheritedWindow, 'now'));
    }
    setOpen(true);
  };

  // The window the chip shows is the same in both modes; only its affordances
  // differ, so the two paths share one description of it.
  const chip = {
    icon: <LuClock />,
    label,
    inherited: !pinned,
  };

  if (readOnly) {
    return <HeaderChip {...chip} title={pinned ? label : `${label} — inherited from the frame`} />;
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => (details.open ? handleOpen() : setOpen(false))}
      positioning={{ placement: 'bottom-end', gutter: 4 }}
      lazyMount
      unmountOnExit
    >
      <Popover.Anchor minW={0}>
        <HeaderChip
          {...chip}
          title={pinned ? label : `${label} — inherited; click to pin a window`}
          onClick={handleOpen}
          onClear={pinned ? () => onChange(null) : undefined}
        />
      </Popover.Anchor>
      <Portal>
        <Popover.Positioner>
          {/* The popover is portaled but a React-tree descendant of the cell
              header, so synthetic clicks would bubble to the header's collapse
              toggle; stop them here. Chrome (border, square corners, shadow)
              comes from the shared popover recipe. */}
          <Popover.Content
            w="auto"
            maxW="560px"
            padding="sm"
            onClick={(event) => event.stopPropagation()}
          >
            <TimerangePickerPanel
              timerange={seed ?? { start: 0, end: 0 }}
              onApply={(range) => {
                onChange({
                  from: new Date(range.start).toISOString(),
                  to: new Date(range.end).toISOString(),
                });
                setOpen(false);
              }}
              onCancel={() => setOpen(false)}
            />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
