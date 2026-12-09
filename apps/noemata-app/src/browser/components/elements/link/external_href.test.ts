import { describe, expect, it } from 'vitest';
import { isExternalHref } from './external_href.ts';

describe('isExternalHref', () => {
  it('treats hrefs with a scheme or a protocol-relative prefix as external', () => {
    const hrefs = [
      'https://example.com',
      'http://example.com/a',
      'mailto:ops@example.com',
      '//cdn.example.com/x',
      '/workspace/publish',
      '/+/manage/secrets',
      'services/checkout',
      '?tab=logs',
      '#section',
    ];
    expect(Object.fromEntries(hrefs.map((href) => [href, isExternalHref(href)]))).toEqual({
      'https://example.com': true,
      'http://example.com/a': true,
      'mailto:ops@example.com': true,
      '//cdn.example.com/x': true,
      '/workspace/publish': false,
      '/+/manage/secrets': false,
      'services/checkout': false,
      '?tab=logs': false,
      '#section': false,
    });
  });
});
