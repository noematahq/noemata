import {
  getMeter,
  METER_SCOPE_RUNTIME,
  METRIC_THREAD_CPU_TIME,
  METRIC_THREAD_HEAP_LIMIT,
  METRIC_THREAD_HEAP_USED,
  METRIC_THREAD_MEMORY_ARRAY_BUFFERS,
  METRIC_THREAD_MEMORY_EXTERNAL,
} from '@noemata/telemetry';
import {
  ATTR_CPU_MODE,
  ATTR_NOEMATA_THREAD_INDEX,
  ATTR_NOEMATA_THREAD_KIND,
} from '@noemata/telemetry/semconv';
import type { ThreadStatsSample } from './thread_stats_protocol.ts';

interface CpuSeconds {
  user: number;
  system: number;
}

interface LiveThread {
  kind: string;
  index: number;
  cpu: ThreadStatsSample['cpu'];
  heap: ThreadStatsSample['heap'];
  memory: ThreadStatsSample['memory'];
}

/**
 * Aggregates worker CPU time by kind and reports heap and memory outside the
 * heap for each live thread. Per-thread series use reusable per-kind thread
 * indexes. Retired threads remain in the cumulative CPU total and stop
 * contributing per-thread samples.
 */
export class ThreadStatsRegistry {
  private readonly cpuByKind = new Map<string, CpuSeconds>();
  private readonly threads = new Map<number, LiveThread>();
  private readonly retired = new Set<number>();
  private registered = false;

  record(sample: ThreadStatsSample): void {
    // Ignore samples posted before pool retirement. Their CPU baseline is gone;
    // accepting them would restore the heap series and add old CPU time again.
    if (this.retired.has(sample.threadId)) {
      return;
    }
    this.register();
    const live = this.threads.get(sample.threadId);
    const previous = live?.cpu ?? { user: 0, system: 0 };
    const total = this.cpuByKind.get(sample.kind) ?? { user: 0, system: 0 };
    total.user += Math.max(0, sample.cpu.user - previous.user) / 1e6;
    total.system += Math.max(0, sample.cpu.system - previous.system) / 1e6;
    this.cpuByKind.set(sample.kind, total);
    this.threads.set(sample.threadId, {
      kind: sample.kind,
      index: live?.index ?? this.freeIndex(sample.kind),
      cpu: sample.cpu,
      heap: sample.heap,
      memory: sample.memory,
    });
  }

  /** The pool ended the thread; its index frees up and its CPU stays in its kind's total. */
  retire(threadId: number): void {
    this.threads.delete(threadId);
    this.retired.add(threadId);
  }

  /** The lowest index no live thread of `kind` holds. */
  private freeIndex(kind: string): number {
    const taken = new Set<number>();
    for (const thread of this.threads.values()) {
      if (thread.kind === kind) {
        taken.add(thread.index);
      }
    }
    let index = 0;
    while (taken.has(index)) {
      index++;
    }
    return index;
  }

  private register(): void {
    if (this.registered) {
      return;
    }
    this.registered = true;
    const meter = getMeter(METER_SCOPE_RUNTIME);
    meter.observable(
      'counter',
      METRIC_THREAD_CPU_TIME,
      { description: 'CPU time consumed by one thread kind', unit: 's' },
      (observable) => {
        for (const [kind, total] of this.cpuByKind) {
          const attributes = { [ATTR_NOEMATA_THREAD_KIND]: kind };
          observable.observe(total.user, { ...attributes, [ATTR_CPU_MODE]: 'user' });
          observable.observe(total.system, { ...attributes, [ATTR_CPU_MODE]: 'system' });
        }
      },
    );
    const threadAttributes = (thread: LiveThread) => ({
      [ATTR_NOEMATA_THREAD_KIND]: thread.kind,
      [ATTR_NOEMATA_THREAD_INDEX]: thread.index,
    });
    meter.observable(
      'gauge',
      METRIC_THREAD_HEAP_USED,
      { description: 'V8 heap used by one worker thread', unit: 'By' },
      (observable) => {
        for (const thread of this.threads.values()) {
          observable.observe(thread.heap.used, threadAttributes(thread));
        }
      },
    );
    meter.observable(
      'gauge',
      METRIC_THREAD_HEAP_LIMIT,
      { description: 'V8 heap limit of one worker thread', unit: 'By' },
      (observable) => {
        for (const thread of this.threads.values()) {
          observable.observe(thread.heap.limit, threadAttributes(thread));
        }
      },
    );
    meter.observable(
      'gauge',
      METRIC_THREAD_MEMORY_ARRAY_BUFFERS,
      { description: 'ArrayBuffer bytes one thread allocated', unit: 'By' },
      (observable) => {
        for (const thread of this.threads.values()) {
          observable.observe(thread.memory.arrayBuffers, threadAttributes(thread));
        }
      },
    );
    meter.observable(
      'gauge',
      METRIC_THREAD_MEMORY_EXTERNAL,
      { description: 'External memory V8 accounts to one thread', unit: 'By' },
      (observable) => {
        for (const thread of this.threads.values()) {
          observable.observe(thread.memory.external, threadAttributes(thread));
        }
      },
    );
  }
}
