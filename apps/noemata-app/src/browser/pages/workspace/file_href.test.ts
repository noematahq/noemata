import { describe, expect, it } from 'vitest';
import { fileHref, fileOfHref } from './file_href.ts';

describe('fileHref', () => {
  it('round-trips a path and an entry through the file link URL', () => {
    const targets = [
      { path: '@frames/a.frame.json', entry: null },
      { path: '@frames/checkout/{ServiceName}/index.workflows.json', entry: 'error rate' },
      { path: '@frames/b.workflows.json#literal', entry: 'x&y=z' },
    ];
    const hrefs = targets.map(fileHref);
    expect(hrefs).toEqual([
      '/workspace?file=%40frames%2Fa.frame.json',
      '/workspace?file=%40frames%2Fcheckout%2F%7BServiceName%7D%2Findex.workflows.json&entry=error+rate',
      '/workspace?file=%40frames%2Fb.workflows.json%23literal&entry=x%26y%3Dz',
    ]);
    expect(hrefs.map((href) => fileOfHref(new URL(href, 'https://app.test')))).toEqual(targets);
  });

  it('names no file for other URLs', () => {
    expect(
      [
        '/workspace',
        '/workspace?file=',
        '/workspace/publish?file=a',
        '/@frames/services?file=a',
      ].map((href) => fileOfHref(new URL(href, 'https://app.test'))),
    ).toEqual([null, null, null, null]);
  });
});
