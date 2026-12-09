import { expect, test } from 'vitest';
import { MappingOrigins, parseMemoryMappings, parsePerfHeader } from './native_analysis.ts';

test('perf headers preserve fault sampling periods and syscall thread identity', () => {
  expect([
    parsePerfHeader('MainThread 92/93 233.498426230: 16 page-faults: '),
    parsePerfHeader(
      'MainThread 92/92 [004] 233.498397313: syscalls:sys_enter_mmap: len: 0x00080000',
    ),
  ]).toEqual([
    {
      pid: 92,
      tid: 93,
      time: 233.49842623,
      period: 16,
      name: 'page-faults',
      detail: '',
      stack: [],
    },
    {
      pid: 92,
      tid: 92,
      time: 233.498397313,
      period: 1,
      name: 'syscalls:sys_enter_mmap',
      detail: 'len: 0x00080000',
      stack: [],
    },
  ]);
});

test('partial unmapping and address reuse do not attribute new mappings to old owners', () => {
  const mappings = new MappingOrigins(4096);
  const region = (start: number, end: number) => ({
    start,
    end,
    path: '',
    permissions: 'rw-p',
    rss: 4096,
    anonymous: 4096,
  });
  mappings.add(4096, 12288, ['v8::base::OS::Allocate']);
  mappings.remove(8192, 12288);
  expect([
    mappings.classify(region(4096, 8192)),
    mappings.classify(region(8192, 12288)),
    mappings.classify(region(12288, 16384)),
  ]).toEqual(['V8 page allocation', 'mixed or untracked', 'V8 page allocation']);
  mappings.add(8192, 4096, ['malloc']);
  expect([mappings.classify(region(8192, 12288)), mappings.classify(region(4096, 16384))]).toEqual([
    'native allocator',
    'mixed or untracked',
  ]);
  mappings.remove(8192, 8193);
  expect(mappings.classify(region(8192, 12288))).toBe('mixed or untracked');
  mappings.add(8192, 4096, ['malloc', 'v8::internal::MemoryAllocator::AllocatePage']);
  expect(mappings.classify(region(8192, 12288))).toBe('native allocator');
});

test('smaps keeps file paths, permissions and anonymous bytes separate from RSS', () => {
  expect(
    parseMemoryMappings(
      '1000-2000 rw-p 00000000 00:00 0\nRss: 4 kB\nAnonymous: 4 kB\n2000-4000 r-xp 00000000 00:01 12 /usr/local/bin/node\nRss: 8 kB\nAnonymous: 0 kB\n',
    ),
  ).toEqual([
    { start: 4096, end: 8192, permissions: 'rw-p', path: '', rss: 4096, anonymous: 4096 },
    {
      start: 8192,
      end: 16384,
      permissions: 'r-xp',
      path: '/usr/local/bin/node',
      rss: 8192,
      anonymous: 0,
    },
  ]);
});
