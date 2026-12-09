import { expect, test } from 'vitest';
import { parseSmaps } from './linux_memory.ts';

test('kernel memory fields become bytes without treating mapping addresses or counts as memory', () => {
  expect(
    parseSmaps(`00400000-7fffffffffff ---p 00000000 00:00 0 [rollup]
Rss:              4096 kB
Pss_Anon:          2048 kB
Private_Dirty:     1024 kB
Threads:          8
Swap:             0 kB
`),
  ).toEqual({ Rss: 4194304, Pss_Anon: 2097152, Private_Dirty: 1048576, Swap: 0 });
});
