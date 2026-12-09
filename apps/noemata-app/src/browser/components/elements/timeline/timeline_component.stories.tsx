import { useContext, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementTimelineInput,
  TimelineChip,
  TimelineItem,
  TimelineLabel,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { LinkAnchorContext } from '../link/link_anchor_context.tsx';
import { TimelineComponent } from './timeline_component.tsx';

const meta = preview.meta({
  title: '@element/timeline',
  parameters: { layout: 'padded' },
});

const T0 = new Date('2026-08-21T14:00:00Z').getTime();
const MINUTE = 60_000;
const at = (m: number) => T0 + m * MINUTE;
const DOMAIN = { start: T0, end: at(180) };

/** The incident narrative shared with the design explorations. */
const ITEMS: TimelineItem[] = [
  {
    index: 0,
    t: at(12),
    label: 'Deploy frontend-web v2.14.1',
    severity: 'neutral',
    detail: 'canary → 100%',
    before: 'v2.14.0',
    after: 'v2.14.1',
  },
  {
    index: 1,
    t: at(30),
    label: 'Sampling rate 10% → 25%',
    severity: 'neutral',
    before: '10%',
    after: '25%',
  },
  {
    index: 2,
    t: at(58),
    label: 'TypeError: t.pageView is not a function',
    severity: 'warning',
    detail: '41 occurrences',
  },
  {
    index: 3,
    t: at(94),
    label: 'Deploy frontend-web v2.14.2',
    severity: 'neutral',
    detail: 'rollout 4 m',
    before: 'v2.14.1',
    after: 'v2.14.2',
  },
  {
    index: 4,
    t: at(95),
    label: 'p95 latency baseline shift',
    severity: 'warning',
    detail: '+112% vs previous 6 h',
    before: '181 ms',
    after: '384 ms',
  },
  {
    index: 5,
    t: at(98),
    label: 'High p95 latency on frontend-web',
    severity: 'critical',
    transition: 'fired',
    window: { end: at(126) },
    detail: 'p95 812 ms > 500 ms for 5 m',
    before: 'ok',
    after: 'firing',
  },
  {
    index: 6,
    t: at(101),
    label: 'FetchError: /api/cart timed out',
    severity: 'critical',
    detail: '203 occurrences',
  },
  {
    index: 7,
    t: at(103),
    label: 'AbortError: signal is aborted',
    severity: 'warning',
    detail: '96 occurrences',
  },
  {
    // Recovery renders neutral: a green mark against the red window reads badly.
    index: 8,
    t: at(126),
    label: 'High p95 latency on frontend-web',
    severity: 'neutral',
    detail: 'recovered after 28 m',
    before: 'firing',
    after: 'ok',
  },
  {
    index: 9,
    t: at(158),
    label: 'Deploy checkout v0.9.7',
    severity: 'neutral',
    before: 'v0.9.6',
    after: 'v0.9.7',
  },
];

/** The caption for one event: its moment and severity, covering only itself. */
function captionFor(index: number, text: string): TimelineLabel {
  const item = ITEMS.find((candidate) => candidate.index === index)!;
  return { index, t: item.t, text, severity: item.severity, events: [index] };
}

/** One caption per annotated event, as a labels table without a pipeline produces. */
const LABELS: TimelineLabel[] = [
  captionFor(0, 'Deploy v2.14.1'),
  captionFor(1, 'Sampling 25%'),
  captionFor(3, 'Deploy v2.14.2'),
  captionFor(4, 'Baseline +112%'),
  captionFor(5, 'High p95 latency'),
  captionFor(8, 'Recovered · 28 m'),
  captionFor(9, 'Deploy checkout'),
];

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <Stack gap="sm">
      <Stack gap="none">
        <Text textStyle="label">{title}</Text>
        {note !== undefined && <Text textStyle="caption">{note}</Text>}
      </Stack>
      {children}
    </Stack>
  );
}

function Timeline({
  maxWidth = '780px',
  height = '160px',
  ...props
}: Partial<ComponentProps<ElementTimelineInput>> & { maxWidth?: string; height?: string }) {
  return (
    <Box maxWidth={maxWidth} height={height}>
      <TimelineComponent layout="rail" items={ITEMS} labels={LABELS} domain={DOMAIN} {...props} />
    </Box>
  );
}

export const Rail = meta.story({
  name: 'Rail',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Annotated rail"
        note="Captions go above a rail pinned to the bottom of the strip. A 2 px left color bar carries severity. The alert window tint runs from fire to resolve. Hover near an event, on a window, or on a caption for its tooltip."
      >
        <Timeline />
      </Section>
    </Stack>
  ),
});

/** The captions fixed above the rail, so the panel-height story keeps the rail at the bottom. */
const LABELS_ABOVE = LABELS.map((label) => ({ ...label, side: 'above' as const }));

export const RailInPanel = meta.story({
  name: 'Rail — panel heights',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Tall panel"
        note="Captions above a rail pinned to the bottom of the strip; spare height stays above the rows."
      >
        <Timeline height="240px" labels={LABELS_ABOVE} />
      </Section>
      <Section
        title="Compact panel"
        note="Fewer rows above the rail: labels that don't fit slide sideways on the same row, then escalate, and the rest drop."
      >
        <Timeline height="110px" labels={LABELS_ABOVE} />
      </Section>
      <Section
        title="Minimum panel"
        note="Not enough vertical room for labels — the rail collapses to bare markers plus the axis."
      >
        <Timeline height="56px" labels={LABELS_ABOVE} />
      </Section>
    </Stack>
  ),
});

export const RailEdgeCases = meta.story({
  name: 'Rail — edge cases',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section title="Single event" note="Domain padded around the one moment by the reducer.">
        <Timeline
          items={[{ ...ITEMS[5], window: undefined }]}
          labels={[captionFor(5, 'High p95 latency')]}
          domain={{ start: at(68), end: at(128) }}
        />
      </Section>
      <Section
        title="Dense cluster"
        note="Adjacent events overlap; hovering raises the nearest marker to the front."
      >
        <Timeline
          items={ITEMS.map((item, i) => ({ ...item, t: at(88 + i * 1.5), window: undefined }))}
          labels={[]}
        />
      </Section>
      <Section title="Long labels" note="Labels clamp to the strip edges and tier up on collision.">
        <Timeline
          labels={LABELS.map((label) => ({
            ...label,
            text: `${label.text} — with a much longer annotation`,
          }))}
        />
      </Section>
      <Section title="No labels" note="Nothing annotated: the rail collapses to bare markers.">
        <Timeline labels={[]} />
      </Section>
      <Section
        title="Partially out of domain"
        note="Events and a still-open window run past both edges; markers outside the domain drop, the tint clamps."
      >
        <Timeline
          items={ITEMS.map((item) =>
            item.window === undefined ? item : { ...item, window: { end: null } },
          )}
          domain={{ start: at(60), end: at(120) }}
        />
      </Section>
      <Section title="All neutral" note="No severity channel authored — everything reads calm.">
        <Timeline
          items={ITEMS.map((item) => ({ ...item, severity: 'neutral' as const }))}
          labels={LABELS.map((label) => ({ ...label, severity: 'neutral' as const }))}
        />
      </Section>
      <Section
        title="Overlapping windows"
        note="A warning window overlapping the critical one. Hovering inside both picks the narrower window."
      >
        <Timeline
          items={ITEMS.map((item) =>
            item.index === 4 ? { ...item, window: { end: at(140) } } : item,
          )}
        />
      </Section>
    </Stack>
  ),
});

/** Six instances of one failing workflow and a burst of new workspaces, as a grouped pipeline yields them. */
const GROUPED_ITEMS: TimelineItem[] = [
  ...Array.from({ length: 6 }, (_, i): TimelineItem => ({
    index: i,
    t: at(40 + i * 4),
    label: `workflow_failing · run_${i + 1}`,
    severity: i === 3 ? 'critical' : 'warning',
    ...(i === 3 && { window: { end: at(64) } }),
  })),
  ...Array.from({ length: 4 }, (_, i): TimelineItem => ({
    index: 6 + i,
    t: at(46 + i * 3),
    label: `new_workspace · ws_${i + 1}`,
    severity: 'info',
  })),
  { index: 10, t: at(130), label: 'server_api_errors', severity: 'critical' },
  { index: 11, t: at(150), label: 'server_api_errors', severity: 'neutral' },
];

/** Labels grouped per rule, critical first — the table order is the placement priority. */
const GROUPED_LABELS: TimelineLabel[] = [
  {
    index: 0,
    t: at(40),
    text: 'workflow_failing',
    severity: 'critical',
    count: 6,
    events: [0, 1, 2, 3, 4, 5],
  },
  {
    index: 1,
    t: at(130),
    text: 'server_api_errors',
    severity: 'critical',
    count: 2,
    events: [10, 11],
  },
  { index: 2, t: at(46), text: 'new_workspace', severity: 'info', count: 4, events: [6, 7, 8, 9] },
];

const GROUPED_CHIPS: TimelineChip[] = [
  {
    index: 0,
    label: 'workflow_failing',
    severity: 'critical',
    count: 6,
    events: [0, 1, 2, 3, 4, 5],
  },
  { index: 1, label: 'server_api_errors', severity: 'critical', count: 2, events: [10, 11] },
  { index: 2, label: 'new_workspace', severity: 'info', count: 4, events: [6, 7, 8, 9] },
];

const MANY_CHIPS: TimelineChip[] = [
  ...GROUPED_CHIPS,
  ...['queue_backlog', 'disk_pressure', 'slow_queries', 'cert_expiry', 'pod_restarts'].map(
    (label, offset): TimelineChip => ({
      index: GROUPED_CHIPS.length + offset,
      label,
      severity: 'warning',
      count: offset + 1,
      events: [],
    }),
  ),
];

export const RailLabelsAndChips = meta.story({
  name: 'Rail — grouped labels and chips',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Grouped captions"
        note="One caption per rule with a ×N count, placed in table order. Hover a caption to raise the events it covers."
      >
        <Timeline items={GROUPED_ITEMS} labels={GROUPED_LABELS} height="96px" />
      </Section>
      <Section
        title="Fixed sides"
        note="Critical rules fixed above, the rest below; a side column in the labels table decides."
      >
        <Timeline
          items={GROUPED_ITEMS}
          labels={GROUPED_LABELS.map((label) => ({
            ...label,
            side: label.severity === 'critical' ? ('above' as const) : ('below' as const),
          }))}
          height="96px"
        />
      </Section>
      <Section
        title="Chips"
        note="One chip per rule with its count and peak severity. Clicking a chip hides its events and captions on this rail."
      >
        <Timeline
          items={GROUPED_ITEMS}
          labels={GROUPED_LABELS}
          chips={GROUPED_CHIPS}
          height="124px"
        />
      </Section>
      <Section
        title="Chip overflow"
        note="Chips stay on one row. Select an entry in the +N menu to toggle its chip."
      >
        <Box maxWidth="96">
          <Timeline
            items={GROUPED_ITEMS}
            labels={GROUPED_LABELS}
            chips={MANY_CHIPS}
            height="124px"
          />
        </Box>
      </Section>
    </Stack>
  ),
});

/** Assigns `new_workspace` events to Changes and all other grouped events to Alerts. */
const ROW_OF_RULE = (text: string) => (text.startsWith('new_workspace') ? 1 : 0);
const ROW_ITEMS: TimelineItem[] = GROUPED_ITEMS.map((item) => ({
  ...item,
  row: ROW_OF_RULE(item.label),
}));
const ROW_LABELS: TimelineLabel[] = GROUPED_LABELS.map((label) => ({
  ...label,
  row: ROW_OF_RULE(label.text),
}));

export const RailRows = meta.story({
  name: 'Rail — fy rows',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Rows dividing the height"
        note="Each fy reading gets a row of markers and captions. The rows share one time axis, and each title is centred on its row."
      >
        <Timeline
          items={ROW_ITEMS}
          labels={ROW_LABELS}
          chips={GROUPED_CHIPS}
          fy={{ rows: ['Alerts', 'Changes'], axis: true }}
          height="188px"
        />
      </Section>
      <Section
        title="Fixed row height"
        note="Each row stays 60 px tall when the block height changes."
      >
        <Timeline
          items={ROW_ITEMS}
          labels={ROW_LABELS}
          fy={{ rows: ['Alerts', 'Changes'], axis: true, rowHeight: 60 }}
          height="160px"
        />
      </Section>
      <Section
        title="Long titles"
        note="The gutter fits titles up to 96 px. Longer titles are truncated; hovering shows the full title."
      >
        <Timeline
          items={ROW_ITEMS}
          labels={ROW_LABELS}
          fy={{ rows: ['Alert transitions and escalations', 'Changes'], axis: true }}
          height="160px"
        />
      </Section>
      <Section
        title="Hidden titles"
        note="With axis: false, rows render without titles or a gutter."
      >
        <Timeline
          items={ROW_ITEMS}
          labels={ROW_LABELS}
          fy={{ rows: ['Alerts', 'Changes'], axis: false }}
          height="160px"
        />
      </Section>
      <Section
        title="A row without events"
        note="A row listed in the domain stays visible when it has no events in the time window."
      >
        <Timeline
          items={ROW_ITEMS.filter((item) => item.row === 0)}
          labels={ROW_LABELS.filter((label) => label.row === 0)}
          fy={{ rows: ['Alerts', 'Changes'], axis: true }}
          height="160px"
        />
      </Section>
    </Stack>
  ),
});

function ClickableTimeline() {
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined);
  return (
    <Stack gap="sm">
      <Timeline
        onItemClick={(item) => setSelectedIndex(item.index)}
        itemAriaHasPopup="dialog"
        selectedIndex={selectedIndex}
      />
      <Text textStyle="caption">
        {selectedIndex === undefined
          ? 'Nothing selected — click an event.'
          : `Selected: ${ITEMS.find((item) => item.index === selectedIndex)?.label}`}
      </Text>
    </Stack>
  );
}

export const Interaction = meta.story({
  name: 'Interaction — click + selection',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section title="Rail" note="Click lands on the hovered (nearest) event.">
        <ClickableTimeline />
      </Section>
    </Stack>
  ),
});

/** Applies the host's anchor props, as `@element/link` does. */
function StoryLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} {...useContext(LinkAnchorContext)}>
      {children}
    </a>
  );
}

/** Link elements used by the timeline interaction story. */
const LINK_CHILDREN = {
  children: {
    detail: null,
    itemLinks: GROUPED_ITEMS.map((item) => (
      <StoryLink key={item.index} href={`#event-${item.index}`}>
        {item.label}
      </StoryLink>
    )),
    labelLinks: GROUPED_LABELS.map((label) => (
      <StoryLink key={label.index} href={`#rule-${label.text}`}>
        {label.text}
      </StoryLink>
    )),
  },
};

export const Links = meta.story({
  name: 'Interaction — links',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Rail"
        note="Each event and caption is a link. Hover an event, or Tab to the rail and move between events with the arrow keys. Press Enter to follow the focused link."
      >
        <Timeline items={GROUPED_ITEMS} labels={GROUPED_LABELS} height="96px" {...LINK_CHILDREN} />
      </Section>
    </Stack>
  ),
});

/** The link elements of {@link LINK_CHILDREN}, with no anchor for the first event. */
const PEEK_CHILDREN = {
  children: {
    ...LINK_CHILDREN.children,
    itemLinks: LINK_CHILDREN.children.itemLinks.map((link, index) =>
      index === 0 ? <span key="no-target">{GROUPED_ITEMS[0].label}</span> : link,
    ),
  },
};

function PeekTimeline({ layout = 'rail' }: { layout?: 'rail' | 'tall' }) {
  const [opened, setOpened] = useState<string>();
  return (
    <Stack gap="sm">
      <Timeline
        layout={layout}
        {...(layout === 'tall' && { tall: { compact: true, rowHeight: '1', cap: 12 } })}
        items={GROUPED_ITEMS}
        labels={GROUPED_LABELS}
        height={layout === 'tall' ? '420px' : '96px'}
        onItemClick={(item) => setOpened(item.label)}
        onLabelClick={(label) => setOpened(label.text)}
        itemAriaHasPopup="dialog"
        labelAriaHasPopup="dialog"
        {...PEEK_CHILDREN}
      />
      <Text textStyle="caption" data-testid={`peek-opened-${layout}`}>
        {opened === undefined ? 'Nothing opened.' : `Opened: ${opened}`}
      </Text>
    </Stack>
  );
}

export const Peek = meta.story({
  name: 'Interaction — peek',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Rail"
        note="Each event and caption links to a target and opens a triggerable on an unmodified click or Enter. Modified clicks or Enter follow the link. The first event has an empty link target, so it has no anchor; clicking it opens the triggerable."
      >
        <PeekTimeline />
      </Section>
      <Section title="Tall" note="Each row is a link that opens a triggerable.">
        <PeekTimeline layout="tall" />
      </Section>
    </Stack>
  ),
});

export const Empty = meta.story({
  name: 'Empty',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section title="Empty result" note="The block's empty element renders in place of the strip.">
        <TimelineComponent layout="rail" items={[]} domain={{ start: 0, end: 1 }}>
          {{
            detail: null,
            empty: (
              <Text textStyle="caption" padding="md">
                No events in this window
              </Text>
            ),
          }}
        </TimelineComponent>
      </Section>
    </Stack>
  ),
});

const TALL_DEFAULT: {
  compact: boolean;
  rowHeight: '1' | '1.5';
  cap: number;
} = { compact: false, rowHeight: '1.5', cap: 8 };

/**
 * A placeholder "append" block per row, standing in for the runtime-reduced
 * child a real block would pass in. Colored by severity so the visual weight
 * matches the story's incident.
 */
function makeAppends(items: TimelineItem[], render: (item: TimelineItem) => ReactNode) {
  const appends: (ReactNode | null)[] = [];
  for (const item of items) {
    appends[item.index] = render(item);
  }
  return appends;
}

const SPARK_APPENDS = makeAppends(ITEMS, (item) => (
  <Box
    width="120px"
    height="30px"
    borderWidth="1px"
    borderColor="border"
    borderRadius="xs"
    display="flex"
    alignItems="center"
    justifyContent="center"
    style={{ background: `color-mix(in oklab, currentColor 6%, transparent)` }}
  >
    <Text textStyle="caption" color="fg.subtle">
      {item.severity} spark
    </Text>
  </Box>
));

const KV_APPENDS = makeAppends(ITEMS, (item) => (
  <Text textStyle="caption" color="fg.subtle" style={{ minWidth: '80px', textAlign: 'right' }}>
    {item.severity}
  </Text>
));

function TallTimeline({
  height = '520px',
  ...props
}: Partial<ComponentProps<ElementTimelineInput>> & { height?: string }) {
  return (
    <Box maxWidth="620px" height={height}>
      <TimelineComponent
        layout="tall"
        tall={TALL_DEFAULT}
        items={ITEMS}
        domain={DOMAIN}
        {...props}
      />
    </Box>
  );
}

export const Tall = meta.story({
  name: 'Tall',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Latest-first feed, no append"
        note="Rows read from top down; the center rail's segments between rows tint by the enclosing window (critical through the incident, plain border elsewhere)."
      >
        <TallTimeline />
      </Section>
    </Stack>
  ),
});

export const TallWithAppend = meta.story({
  name: 'Tall — with append',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Per-row block rendered right-aligned"
        note="`tall.append` is a block reduced once per row in a scope where the event's fields (and any `defer`-joined columns) are bound. Here the append is a plot placeholder; a real consumer wires `@block/plot` reading a joined sub-Table."
      >
        <TallTimeline>{{ detail: null, appends: SPARK_APPENDS } as never}</TallTimeline>
      </Section>
    </Stack>
  ),
});

export const TallCompact = meta.story({
  name: 'Tall — compact',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="One-line rows, smaller marker"
        note="`tall.compact` drops the caption and shrinks the marker; the row still carries its append."
      >
        <TallTimeline tall={{ compact: true, rowHeight: '1', cap: 8 }}>
          {{ detail: null, appends: KV_APPENDS } as never}
        </TallTimeline>
      </Section>
    </Stack>
  ),
});

export const TallPending = meta.story({
  name: 'Tall — append pending',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Defer entry in flight"
        note="Rows render immediately; each reserves the append's width so nothing shifts as defers land."
      >
        <TallTimeline pendingDefers />
      </Section>
    </Stack>
  ),
});

export const TallCap = meta.story({
  name: 'Tall — capped with … more',
  render: () => (
    <Stack gap="2xl" padding="lg">
      <Section
        title="Cap + expand"
        note="`tall.overflow.cap.rows` limits the visible rows; a `… N more` link expands the rest in place. (A drawer variant is planned.)"
      >
        <TallTimeline tall={{ compact: false, rowHeight: '1.5', cap: 4 }} />
      </Section>
    </Stack>
  ),
});
