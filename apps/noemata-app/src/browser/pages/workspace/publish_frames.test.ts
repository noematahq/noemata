import { describe, expect, it } from 'vitest';
import { fileFramesIn, routeTrieOf } from '@noemata/frames/shared/store/route_hosts.ts';
import { NO_FRAMES, publishFramesOf } from './publish_frames.ts';

const DRAFT = routeTrieOf(['@frames/app/index.frame.json', '@frames/app/index.page.json']);

const SERVED = routeTrieOf([
  '@frames/app/index.frame.json',
  '@frames/app/legacy/index.frame.json',
  '@frames/app/legacy/index.page.json',
]);

const draft = (path: string) => fileFramesIn(DRAFT, path);

describe('publishFramesOf', () => {
  it('looks up kept paths in the draft and deleted paths in the served revision', () => {
    const framesOf = publishFramesOf(draft, (path) => fileFramesIn(SERVED, path));
    expect({
      kept: framesOf('@frames/app/index.page.json', false),
      deleted: framesOf('@frames/app/legacy/index.page.json', true),
      outside: framesOf('README.md', false),
    }).toEqual({
      kept: [{ route: 'app', folder: '@frames/app' }],
      deleted: [
        { route: 'app', folder: '@frames/app' },
        { route: 'app/legacy', folder: '@frames/app/legacy' },
      ],
      outside: [],
    });
  });

  it('places deleted paths at the root without a served lookup', () => {
    expect(publishFramesOf(draft, NO_FRAMES)('@frames/app/legacy/index.page.json', true)).toEqual(
      [],
    );
  });
});
