import { describe, expect, it } from 'vitest';
import { planId } from '@noemata/frames/shared/db/plan_id.ts';
import { queryUsageHref, resourcePageHref, resourceRefName } from './usage_page_href.ts';

describe('usage page links', () => {
  it('links a plan key to the query usage of its plan ID', () => {
    expect(queryUsageHref('plan-key')).toContain(`+/manage/queries/${planId('plan-key')}`);
  });

  it("names a declaration by its entry key and links it under the owner of its file's frame", () => {
    expect({
      name: resourceRefName('@frames/@claude_code/acceleration.resources.json#usage'),
      bare: resourceRefName('usage'),
      pack: resourcePageHref('@claude_code', 'acceleration.resources.json#usage'),
      root: resourcePageHref('', 'otel.resources.json#usage'),
      inherited: resourcePageHref('@clickhouse/+/detections', 'x.resources.json#parts'),
    }).toEqual({
      name: 'usage',
      bare: 'usage',
      pack: expect.stringContaining('@claude_code/+/manage/resources/usage'),
      root: expect.stringContaining('+/manage/resources/usage'),
      inherited: expect.stringContaining('@clickhouse/+/manage/resources/parts'),
    });
  });
});
