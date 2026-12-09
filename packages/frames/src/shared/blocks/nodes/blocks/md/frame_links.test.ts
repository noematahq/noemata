import { describe, expect, test } from 'vitest';
import { markdownFrameLinks, replaceFrameLinks } from './frame_links.ts';

const TEXT = [
  'See [Hosts](frame:@opentelemetry/hosts) and [Memory](frame:@opentelemetry/hosts/{HostName}/memory).',
  '',
  'Again: [Hosts](frame:@opentelemetry/hosts), and [docs](https://example.com).',
  '',
  '```block',
  '{ "@block/md": "[Inside](frame:@opentelemetry/hosts)" }',
  '```',
  '',
  '    [Indented](frame:@opentelemetry/hosts)',
].join('\n');

describe('markdownFrameLinks', () => {
  test('lists distinct prose targets and skips code', () => {
    expect(markdownFrameLinks(TEXT)).toEqual([
      '@opentelemetry/hosts',
      '@opentelemetry/hosts/{HostName}/memory',
    ]);
  });
});

describe('replaceFrameLinks', () => {
  test('rewrites prose links, drops unresolved ones to their label, and leaves code alone', () => {
    expect(
      replaceFrameLinks(TEXT, (target) =>
        target.includes('{') ? null : `/@frames/${target}?from=now-1h`,
      ),
    ).toBe(
      [
        'See [Hosts](/@frames/@opentelemetry/hosts?from=now-1h) and Memory.',
        '',
        'Again: [Hosts](/@frames/@opentelemetry/hosts?from=now-1h), and [docs](https://example.com).',
        '',
        '```block',
        '{ "@block/md": "[Inside](frame:@opentelemetry/hosts)" }',
        '```',
        '',
        '    [Indented](frame:@opentelemetry/hosts)',
      ].join('\n'),
    );
  });
});
