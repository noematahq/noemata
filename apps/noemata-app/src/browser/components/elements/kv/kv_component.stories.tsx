import type { ReactNode } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/kv',
  component: ElementStory,
  parameters: { layout: 'centered' },
});

/** A drawer-width frame so the record reads like a real side panel. */
function Drawer({ children }: { children: ReactNode }) {
  return <div style={{ width: 360 }}>{children}</div>;
}

/** A single span-like record, as a table row `click` drawer would bind it. */
const SPAN_ROW = {
  ServiceName: 'checkout',
  SpanName: 'POST /api/checkout',
  SpanKind: 'Server',
  StatusCode: 'ERROR',
  TraceId: '7b3a9f2c1d4e5a6b8c0d1e2f3a4b5c6d',
  SpanId: 'a1b2c3d4e5f60718',
  DurationMs: 1240,
  StartTime: 1_721_304_000_000,
  HttpStatus: 500,
  RequestBytes: 8421,
  ErrorRate: 0.084,
  IsHot: true,
};

const SERVICE_ROW = {
  Kind: 'Browser (RUM)',
  Language: 'webjs',
  Environment: null,
  Version: null,
  LastSeen: 'less than 10 seconds ago',
};

/**
 * The headline example: a grouped span drawer — identity (with a status badge
 * and ids), timing (duration + date formats), and a response section
 * whose error rate is toned by a conditional `color`.
 */
export const SpanRecord = meta.story({
  name: 'Span record (grouped)',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [SPAN_ROW] },
            title: 'Span details',
            sections: [
              {
                title: 'Identity',
                columns: [
                  { value: 'ServiceName', title: 'Service' },
                  { value: 'SpanName', title: 'Operation' },
                  {
                    title: 'Status',
                    block: {
                      '@block/badge': {
                        title: { '@expr/get_context': 'StatusCode' },
                        color: 'error',
                      },
                    },
                  },
                  { value: 'TraceId', title: 'Trace ID' },
                  { value: 'SpanId', title: 'Span ID' },
                ],
              },
              {
                title: 'Timing',
                columns: [
                  {
                    value: 'DurationMs',
                    title: 'Duration',
                    format: { duration: { input: 'milliseconds', output: 'auto' } },
                  },
                  { value: 'StartTime', title: 'Started', format: 'date' },
                ],
              },
              {
                title: 'Response',
                columns: [
                  { value: 'HttpStatus', title: 'HTTP status' },
                  { value: 'RequestBytes', title: 'Request size', format: 'bytes' },
                  {
                    title: 'Error budget',
                    block: {
                      '@block/progress': {
                        size: 'sm',
                        value: 0.62,
                        append: '62% left',
                      },
                    },
                  },
                  {
                    title: 'Error rate',
                    value: { '@expr/get_context': 'ErrorRate' },
                    format: 'percent',
                    color: {
                      '@expr/case': {
                        lookup: {
                          from: { '@expr/get': 'IsHot' },
                          cases: { true: { '@expr/literal': 'error' } },
                          default: { '@expr/literal': 'success' },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        }}
      />
    </Drawer>
  ),
});

/** Row direction: single-line pairs separated by rules — the header strip. */
export const RowDirection = meta.story({
  name: 'Row direction (header strip)',
  render: () => (
    <div style={{ width: 720 }}>
      <ElementStory
        block={{
          '@block/kv': {
            from: {
              '@expr/data_table': [SERVICE_ROW],
            },
            chrome: false,
            direction: 'row',
            columns: [
              { value: 'Kind', title: 'Kind' },
              { value: 'Language', title: 'Language' },
              { value: 'Environment', title: 'Environment' },
              { value: 'Version', title: 'Version' },
              { value: 'LastSeen', title: 'Last seen' },
            ],
          },
        }}
      />
    </div>
  ),
});

/**
 * Long labels and values on a panel: each stays on one line, truncates, and
 * shows its full text in a tooltip on hover. Links on the panel show their
 * underline on hover only.
 */
export const LongValues = meta.story({
  name: 'Long labels and values',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [{ Detector: 'appears' }] },
            title: 'Workload image changed',
            columns: [
              {
                title: 'Frame',
                block: {
                  '@block/link': {
                    to: {
                      url: '/frames/k8s',
                      text: '@opentelemetry/k8s/noemata-otel-demo/namespaces/otel-demo/workloads/CronJob/shop-smoke-29959915-8tg8f',
                    },
                  },
                },
              },
              { value: 'Detector', title: 'A detector label too long to fit in its row' },
              {
                title: 'Kind',
                block: { '@block/badge': { title: 'Deployment', variant: 'outline' } },
              },
            ],
          },
        }}
      />
    </Drawer>
  ),
});

/** A row-direction strip off a panel: links keep their underline, badges sit centered. */
export const RowDirectionLinksAndBadges = meta.story({
  name: 'Row direction (links and badges)',
  render: () => (
    <div style={{ width: 720 }}>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [{ Phase: 'Running' }] },
            chrome: false,
            direction: 'row',
            columns: [
              { value: 'Phase', title: 'Phase' },
              {
                title: 'Workload',
                block: {
                  '@block/link': {
                    to: { url: '/frames/workload', text: 'noemata-workflow-runner' },
                  },
                },
              },
              {
                title: 'Kind',
                block: { '@block/badge': { title: 'Deployment', variant: 'outline' } },
              },
            ],
          },
        }}
      />
    </div>
  ),
});

/** The horizontal strip can use the same padded outline as the column layout. */
export const RowDirectionOutline = meta.story({
  name: 'Row direction (outline)',
  render: () => (
    <div style={{ width: 720 }}>
      <ElementStory
        block={{
          '@block/kv': {
            from: {
              '@expr/data_table': [SERVICE_ROW],
            },
            chrome: false,
            direction: 'row',
            variant: 'outline',
            columns: [
              { value: 'Kind', title: 'Kind' },
              { value: 'Language', title: 'Language' },
              { value: 'Environment', title: 'Environment' },
              { value: 'Version', title: 'Version' },
              { value: 'LastSeen', title: 'Last seen' },
            ],
          },
        }}
      />
    </div>
  ),
});

/** The flat form: a compact, ungrouped run of facts (the common drawer header). */
export const FlatFacts = meta.story({
  name: 'Flat facts (ungrouped)',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [SPAN_ROW] },
            chrome: false,
            columns: [
              { value: 'ServiceName', title: 'Service' },
              { value: 'SpanName', title: 'Operation' },
              {
                value: 'DurationMs',
                title: 'Duration',
                format: { duration: { input: 'milliseconds', output: 'auto' } },
              },
              { value: 'TraceId', title: 'Trace ID' },
            ],
          },
        }}
      />
    </Drawer>
  ),
});

/** An outlined record uses the same ruled layout inside a padded square border. */
export const Outline = meta.story({
  name: 'Outline surface',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [SPAN_ROW] },
            chrome: false,
            variant: 'outline',
            columns: [
              { value: 'ServiceName', title: 'Service' },
              { value: 'SpanName', title: 'Operation' },
              {
                value: 'DurationMs',
                title: 'Duration',
                format: { duration: { input: 'milliseconds', output: 'auto' } },
              },
              { value: 'TraceId', title: 'Trace ID' },
            ],
          },
        }}
      />
    </Drawer>
  ),
});

/** An empty value renders an em-dash placeholder. */
export const EmptyFields = meta.story({
  name: 'Empty fields (em-dash)',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: {
              '@expr/data_table': [{ ServiceName: 'checkout', TraceId: null, ParentSpanId: null }],
            },
            title: 'Missing values',
            columns: [
              { value: 'ServiceName', title: 'Service' },
              { value: 'TraceId', title: 'Trace ID' },
              { value: 'ParentSpanId', title: 'Parent span' },
            ],
          },
        }}
      />
    </Drawer>
  ),
});

/** No record: an empty `from` shows the authored empty state with a CTA. */
export const EmptyRecord = meta.story({
  name: 'Empty record',
  render: () => (
    <Drawer>
      <ElementStory
        block={{
          '@block/kv': {
            from: { '@expr/data_table': [] },
            title: 'Span details',
            empty: {
              '@block/link': {
                to: { url: '/docs/traces', text: 'About traces' },
              },
            },
            columns: ['ServiceName', 'SpanName'],
          },
        }}
      />
    </Drawer>
  ),
});
