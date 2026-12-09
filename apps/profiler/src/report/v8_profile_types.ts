/** V8 call-frame as emitted in `.cpuprofile` / `.heapprofile` JSON. */
export interface V8CallFrame {
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

/** A `.cpuprofile` as produced by V8 (`Profiler.stop` over CDP, or
 *  `--cpu-prof`). Times are in microseconds. */
export interface V8CpuProfile {
  nodes: V8CpuProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

export interface V8CpuProfileNode {
  id: number;
  callFrame: V8CallFrame;
  hitCount?: number;
  children?: number[];
  positionTicks?: Array<{ line: number; ticks: number }>;
}

/** A sampling allocation profile as produced by `HeapProfiler.stopSampling`. */
export interface V8SamplingHeapProfile {
  head: V8SamplingHeapProfileNode;
  samples?: Array<{ size: number; nodeId: number; ordinal: number }>;
}

export interface V8SamplingHeapProfileNode {
  callFrame: V8CallFrame;
  /** Bytes allocated by this frame, excluding children. */
  selfSize: number;
  id?: number;
  children: V8SamplingHeapProfileNode[];
}
