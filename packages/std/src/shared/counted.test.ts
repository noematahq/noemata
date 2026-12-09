import { describe, expect, it } from 'vitest';
import { counted } from './counted.ts';

describe('counted', () => {
  it('pluralizes with an s unless a plural form is given', () => {
    expect([counted(1, 'target'), counted(2, 'target'), counted(0, 'query', 'queries')]).toEqual([
      '1 target',
      '2 targets',
      '0 queries',
    ]);
  });
});
