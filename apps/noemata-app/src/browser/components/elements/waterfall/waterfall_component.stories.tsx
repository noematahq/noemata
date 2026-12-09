import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { WaterfallComponent } from './waterfall_component.tsx';

function ev(
  id: string,
  parentId: string | null,
  label: string,
  start: number,
  duration: number,
  color?: 'default' | 'info' | 'success' | 'warning' | 'error',
): WaterfallEvent {
  return {
    id,
    parentId,
    duration,
    start,
    end: start + duration,
    header: { label, ...(color !== undefined && { color: { token: color } }) },
  };
}

const BASE_TIME = new Date('2026-03-15T12:00:00Z').getTime();

const basicEvents: WaterfallEvent[] = [
  ev('root', null, 'HTTP GET /api/users', BASE_TIME, 450, 'info'),
  ev('auth', 'root', 'auth.verify', BASE_TIME + 5, 30, 'success'),
  ev('db-conn', 'root', 'db.getConnection', BASE_TIME + 40, 15, 'warning'),
  ev('query-1', 'root', 'db.query SELECT users', BASE_TIME + 60, 180, 'info'),
  ev('parse-1', 'query-1', 'sql.parse', BASE_TIME + 62, 5, 'default'),
  ev('exec-1', 'query-1', 'sql.execute', BASE_TIME + 70, 120, 'default'),
  ev('fetch-1', 'query-1', 'sql.fetchRows', BASE_TIME + 195, 40, 'default'),
  ev('query-2', 'root', 'db.query SELECT roles', BASE_TIME + 250, 80, 'info'),
  ev('parse-2', 'query-2', 'sql.parse', BASE_TIME + 252, 3, 'default'),
  ev('exec-2', 'query-2', 'sql.execute', BASE_TIME + 258, 50, 'default'),
  ev('fetch-2', 'query-2', 'sql.fetchRows', BASE_TIME + 312, 15, 'default'),
  ev('serialize', 'root', 'json.serialize', BASE_TIME + 340, 20, 'success'),
  ev('cache-set', 'root', 'cache.set', BASE_TIME + 365, 10, 'warning'),
  ev('log', 'root', 'log.write', BASE_TIME + 380, 5, 'default'),
  ev('respond', 'root', 'http.respond', BASE_TIME + 390, 8, 'success'),
  ev('metrics', 'root', 'metrics.record', BASE_TIME + 400, 15, 'default'),
  ev('cleanup', 'root', 'conn.release', BASE_TIME + 420, 10, 'default'),
];

function generateLargeTrace(count: number): WaterfallEvent[] {
  const events: WaterfallEvent[] = [];
  const colors = ['info', 'success', 'warning', 'error', 'default'] as const;
  const ops = [
    'http.request',
    'db.query',
    'cache.get',
    'auth.check',
    'grpc.call',
    'queue.publish',
    'file.read',
    's3.get',
    'dns.resolve',
    'tls.handshake',
  ];

  events.push(ev('root', null, 'HTTP POST /api/ingest', BASE_TIME, count * 2, 'info'));

  let cursor = BASE_TIME + 5;
  for (let i = 1; i < count; i++) {
    const parentId = i < 20 ? 'root' : `span-${Math.max(1, i - Math.floor(Math.random() * 5))}`;
    const op = ops[i % ops.length];
    const dur = 1 + Math.floor(Math.random() * 40);
    events.push(ev(`span-${i}`, parentId, `${op} #${i}`, cursor, dur, colors[i % colors.length]));
    cursor += Math.floor(Math.random() * 3) + 1;
  }

  return events;
}

function generateCollapsibleEvents(): WaterfallEvent[] {
  const events: WaterfallEvent[] = [
    ev('root', null, 'HTTP GET /api/batch', BASE_TIME, 800, 'info'),
    ev('init', 'root', 'batch.init', BASE_TIME + 5, 20, 'success'),
  ];

  for (let i = 0; i < 30; i++) {
    events.push(
      ev(
        `item-${i}`,
        'root',
        'batch.processItem',
        BASE_TIME + 30 + i * 20,
        15,
        i % 10 === 9 ? 'error' : 'default',
      ),
    );
  }

  events.push(ev('finalize', 'root', 'batch.finalize', BASE_TIME + 650, 30, 'success'));
  events.push(ev('respond', 'root', 'http.respond', BASE_TIME + 690, 10, 'success'));

  return events;
}

function renderWaterfall(props: React.ComponentProps<typeof WaterfallComponent>) {
  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <WaterfallComponent {...props} />
    </div>
  );
}

const meta = preview.meta({
  title: '@element/waterfall',
  component: WaterfallComponent,
  parameters: { layout: 'fullscreen' },
});

export const Basic = meta.story({
  name: 'Basic (nested)',
  render() {
    return renderWaterfall({ events: basicEvents });
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  render() {
    return (
      <div style={{ padding: 24 }}>
        <HeightMatrix render={() => <WaterfallComponent events={basicEvents} />} />
      </div>
    );
  },
});

export const FlatDisplay = meta.story({
  name: 'Flat display',
  render() {
    return renderWaterfall({ events: basicEvents, display: { flat: {} } });
  },
});

export const LargeTrace = meta.story({
  name: 'Large trace (10k events)',
  render() {
    return renderWaterfall({ events: generateLargeTrace(10_000) });
  },
});

export const CollapsedEvents = meta.story({
  name: 'Collapsed events',
  render() {
    return renderWaterfall({
      events: generateCollapsibleEvents(),
      collapseThreshold: 5,
    });
  },
});

export const ClickCallbacks = meta.story({
  name: 'Click callbacks',
  render() {
    return renderWaterfall({
      events: basicEvents,
      // What the `click` triggerable sends: the same handler on label and bar,
      // the popup hint on every row, and the selected row drawn emphasized.
      rowAriaHasPopup: 'dialog',
      expandedId: 'query-1',
      onHeaderClick: (event: WaterfallEvent) => {
        // eslint-disable-next-line no-console
        console.log('onHeaderClick', event);
      },
      onBarClick: (event: WaterfallEvent) => {
        // eslint-disable-next-line no-console
        console.log('onBarClick', event);
      },
    });
  },
});

export const OrphansAndCycles = meta.story({
  name: 'Orphans & cycles',
  render() {
    const events: WaterfallEvent[] = [
      ev('root', null, 'HTTP GET /api/data', BASE_TIME, 300, 'info'),
      ev('child-1', 'root', 'db.query', BASE_TIME + 10, 100, 'success'),
      ev('child-1a', 'child-1', 'db.exec', BASE_TIME + 20, 60, 'default'),
      ev('child-2', 'root', 'cache.get', BASE_TIME + 120, 50, 'warning'),
      ev('orphan-1', 'missing-parent', 'orphan.task.A', BASE_TIME + 50, 80, 'error'),
      ev('orphan-2', 'also-missing', 'orphan.task.B', BASE_TIME + 200, 40, 'default'),
      ev('cycle-self', 'cycle-self', 'self.referencing', BASE_TIME + 180, 20, 'warning'),
      ev('cycle-a', 'cycle-b', 'mutual.cycle.A', BASE_TIME + 250, 30, 'error'),
      ev('cycle-b', 'cycle-a', 'mutual.cycle.B', BASE_TIME + 260, 20, 'error'),
    ];
    return renderWaterfall({ events });
  },
});

/** A span carrying the block's own channels: a subtitle line and a colour reading. */
function serviceSpan(
  id: string,
  parentId: string | null,
  label: string,
  service: string,
  start: number,
  duration: number,
): WaterfallEvent {
  return {
    id,
    parentId,
    start,
    end: start + duration,
    duration,
    header: { label, subtitle: service, color: { value: service } },
  };
}

const channelEvents: WaterfallEvent[] = [
  serviceSpan('root', null, 'GET /api/cart', 'frontend', BASE_TIME, 420),
  serviceSpan('fetch-cart', 'root', 'GET cartservice/GetCart', 'frontend', BASE_TIME + 10, 180),
  serviceSpan(
    'cart-handler',
    'fetch-cart',
    'oteldemo.CartService/GetCart',
    'cartservice',
    BASE_TIME + 80,
    95,
  ),
  serviceSpan('redis', 'cart-handler', 'HGET cart:1234', 'redis', BASE_TIME + 100, 40),
  serviceSpan(
    'fetch-products',
    'root',
    'GET productcatalog/ListProducts',
    'frontend',
    BASE_TIME + 200,
    190,
  ),
  serviceSpan(
    'catalog-handler',
    'fetch-products',
    'oteldemo.ProductCatalogService/ListProducts',
    'productcatalogservice',
    BASE_TIME + 220,
    150,
  ),
];

export const SubtitleAndColorChannel = meta.story({
  name: 'Subtitle + colour channel',
  render() {
    return renderWaterfall({
      events: channelEvents,
      colorChannel: { kind: 'categorical' },
    });
  },
});

/**
 * A trace whose spans carry phases — the debug panel's shape, where each query
 * divides into the two queue waits, the database's own time, the server's time
 * around it, and what is left for the client.
 */
const phaseEvents: WaterfallEvent[] = [
  ev('panel', null, 'services_overview', BASE_TIME, 420),
  {
    ...ev('q1', 'panel', 'SELECT service, count() FROM traces', BASE_TIME + 10, 180, 'default'),
    segments: [
      { label: 'Client queue', duration: 12, color: 'warning' },
      { label: 'Server queue', duration: 8, color: 'default' },
      { label: 'Database', duration: 120, color: 'info' },
      { label: 'Server', duration: 10, color: 'success' },
      { label: 'Client', duration: 30, color: 'muted' },
    ],
  },
  {
    // A cache hit: nothing queued and the database never ran it.
    ...ev('q2', 'panel', 'SELECT error_rate FROM traces', BASE_TIME + 200, 40, 'default'),
    segments: [
      { label: 'Client queue', duration: 0, color: 'warning' },
      { label: 'Server queue', duration: 0, color: 'default' },
      { label: 'Database', duration: 0, color: 'info' },
      { label: 'Server', duration: 0, color: 'success' },
      { label: 'Client', duration: 40, color: 'muted' },
    ],
  },
  {
    ...ev('q3', 'panel', 'SELECT quantile(0.95)(Duration) FROM traces', BASE_TIME + 250, 170),
    segments: [
      { label: 'Client queue', duration: 40, color: 'warning' },
      { label: 'Server queue', duration: 50, color: 'default' },
      { label: 'Database', duration: 60, color: 'info' },
      { label: 'Server', duration: 5, color: 'success' },
      { label: 'Client', duration: 15, color: 'muted' },
    ],
  },
];

export const Segments = meta.story({
  name: 'Phases within a span',
  render() {
    return renderWaterfall({ events: phaseEvents });
  },
});
