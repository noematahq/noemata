import { parseSmaps } from './linux_memory.ts';

export interface PerfEvent {
  pid: number;
  tid: number;
  time: number;
  period: number;
  name: string;
  detail: string;
  stack: string[];
}

/** Parses perf script headers with PID/TID fields; callchain lines follow each header. */
export function parsePerfHeader(line: string): PerfEvent | null {
  const match =
    /^.*?\s+(\d+)\/(\d+)\s+(?:\[\d+\]\s+)?(\d+\.\d+):\s+(?:(\d+)\s+)?(page-faults|syscalls:sys_\w+):\s*(.*)$/.exec(
      line,
    );
  return match
    ? {
        pid: Number(match[1]),
        tid: Number(match[2]),
        time: Number(match[3]),
        period: Number(match[4] ?? 1),
        name: match[5]!,
        detail: match[6]!,
        stack: [],
      }
    : null;
}

export function parsePerfFrame(line: string): string | null {
  return /^\s+[0-9a-f]+\s+(.+)$/.exec(line)?.[1]?.replace(/\+0x[0-9a-f]+(?= \()/g, '') ?? null;
}

export function nativeCategory(stack: readonly string[]): string {
  const text = stack.join('\n');
  if (
    /v8::internal::.*(?:Scaveng|MarkCompact|MarkSweep|Evacuat|Sweeper|CollectGarbage|CollectAllGarbage|MinorGC|MajorGC)/.test(
      text,
    )
  ) {
    return 'V8 GC';
  }
  if (/(?:wasm-function|wasm:\/\/|Builtin:.*Wasm)/.test(text)) {
    return 'Wasm';
  }
  if (/v8::internal::(?:compiler::|.*(?:Compile|Parser|Scanner|BytecodeGenerator))/.test(text)) {
    return 'V8 compilation';
  }
  if (/v8::/.test(text)) {
    return 'V8 other';
  }
  if (/node::/.test(text)) {
    return 'Node native';
  }
  if (/JS:/.test(text)) {
    return 'JavaScript';
  }
  return 'other or unresolved';
}

export interface MemoryMapping {
  start: number;
  end: number;
  permissions: string;
  path: string;
  rss: number;
  anonymous: number;
}

export function parseMemoryMappings(text: string): MemoryMapping[] {
  return text
    .split(/(?=^[0-9a-f]+-[0-9a-f]+ )/m)
    .filter(Boolean)
    .map((block) => {
      const header = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S+)\s+\S+\s+\S+\s+\d+[ \t]*([^\n]*)\n/.exec(
        block,
      );
      if (!header) {
        throw new SyntaxError('Invalid smaps mapping header');
      }
      const counters = parseSmaps(block);
      return {
        start: Number.parseInt(header[1]!, 16),
        end: Number.parseInt(header[2]!, 16),
        permissions: header[3]!,
        path: header[4]!,
        rss: counters.Rss ?? 0,
        anonymous: counters.Anonymous ?? 0,
      };
    });
}

interface Region {
  start: number;
  end: number;
  origin: string;
}

/** Tracks successful mmap/munmap ranges; reservation bytes never imply resident bytes. */
export class MappingOrigins {
  private regions: Region[] = [];
  private readonly pageSize: number;

  constructor(pageSize: number) {
    this.pageSize = pageSize;
  }

  remove(start: number, end: number) {
    end = Math.ceil(end / this.pageSize) * this.pageSize;
    this.regions = this.regions.flatMap((region) => {
      if (region.end <= start || region.start >= end) {
        return [region];
      }
      return [
        ...(region.start < start ? [{ ...region, end: start }] : []),
        ...(region.end > end ? [{ ...region, start: end }] : []),
      ];
    });
  }

  add(start: number, length: number, stack: readonly string[]) {
    const end = start + Math.ceil(length / this.pageSize) * this.pageSize;
    this.remove(start, end);
    const text = stack.join('\n');
    const origin = /(?:malloc|calloc|realloc|operator new)/.test(text)
      ? 'native allocator'
      : /v8::(?:base::OS::Allocate|(?:base|platform)::PageAllocator::AllocatePages)/.test(text)
        ? 'V8 page allocation'
        : /pthread_create/.test(text)
          ? 'thread stack'
          : 'other or unresolved';
    this.regions.push({ start, end, origin });
  }

  classify(mapping: MemoryMapping): string {
    if (mapping.path.startsWith('/')) {
      return 'file mapping';
    }
    if (mapping.path === '[heap]') {
      return 'native brk heap';
    }
    if (mapping.path) {
      return mapping.path;
    }
    const regions = this.regions.filter(
      (region) => region.start < mapping.end && region.end > mapping.start,
    );
    const covered = regions.reduce(
      (sum, region) =>
        sum + Math.min(region.end, mapping.end) - Math.max(region.start, mapping.start),
      0,
    );
    const origins = new Set(regions.map((region) => region.origin));
    return covered === mapping.end - mapping.start && origins.size === 1
      ? regions[0]!.origin
      : 'mixed or untracked';
  }
}
