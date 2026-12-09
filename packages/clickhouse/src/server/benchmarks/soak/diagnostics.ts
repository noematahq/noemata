import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getHeapSpaceStatistics, getHeapStatistics, writeHeapSnapshot } from 'node:v8';
import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { enableQueryPreparationMetrics } from '@noemata/telemetry';
import { linuxMemory } from './linux_memory.ts';
import { captureNativeMemory } from './native_memory.ts';

const execute = promisify(execFile);

/** Collects cache and memory diagnostics outside the uninstrumented benchmark comparison. */
export async function createDiagnostics(directory: string, snapshots: boolean) {
  await mkdir(directory, { recursive: true });
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
  });
  metrics.setGlobalMeterProvider(provider);
  const stop = enableQueryPreparationMetrics();
  const capture = async (name: string) => {
    captureNativeMemory(name);
    const memory = {
      process: process.memoryUsage(),
      linux: process.platform === 'linux' ? await linuxMemory() : null,
      heap: getHeapStatistics(),
      spaces: getHeapSpaceStatistics(),
    };
    exporter.reset();
    await provider.forceFlush();
    const counters: Record<string, number> = {};
    for (const resource of exporter.getMetrics()) {
      for (const scope of resource.scopeMetrics) {
        for (const metric of scope.metrics) {
          if (
            !metric.descriptor.name.startsWith('noemata.query.') ||
            (metric.dataPointType !== DataPointType.SUM &&
              metric.dataPointType !== DataPointType.GAUGE)
          ) {
            continue;
          }
          for (const point of metric.dataPoints) {
            const attributes = Object.entries(point.attributes).sort();
            counters[`${metric.descriptor.name} ${JSON.stringify(attributes)}`] = point.value;
          }
        }
      }
    }
    await writeFile(join(directory, `${name}.json`), JSON.stringify({ ...memory, counters }));
    if (process.platform === 'darwin') {
      const results = await Promise.allSettled(
        [
          ['vmmap', ['-summary', String(process.pid)]],
          ['footprint', ['-p', String(process.pid), '-f', 'bytes', '--swapped']],
        ].map(async ([command, args]) => {
          assert(typeof command === 'string' && Array.isArray(args));
          const { stdout } = await execute(command, args, { timeout: 30_000 });
          await writeFile(join(directory, `${name}.${command}.txt`), stdout);
        }),
      );
      await writeFile(
        join(directory, `${name}.os-errors.json`),
        JSON.stringify(results.filter((r) => r.status === 'rejected').map((r) => String(r.reason))),
      );
    }
  };
  return {
    capture,
    async collect(name: string) {
      assert(global.gc);
      for (let i = 0; i < 3; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        global.gc();
      }
      await capture(name);
      if (snapshots) {
        writeHeapSnapshot(join(directory, `${name}.heapsnapshot`));
      }
    },
    async reduceMemory() {
      assert(global.gc);
      await global.gc({ type: 'major', execution: 'async', flavor: 'last-resort' });
      await capture('memory-reduced');
    },
    async close() {
      stop();
      await provider.shutdown();
      metrics.disable();
    },
  };
}
