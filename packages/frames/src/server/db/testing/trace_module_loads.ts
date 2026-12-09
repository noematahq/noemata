import { registerHooks } from 'node:module';
import { workerData, type MessagePort } from 'node:worker_threads';

/**
 * Worker script that records the URL of every module it loads, imports
 * `workerData.entry`, and then posts the URLs on `workerData.report`. The
 * remaining `workerData` fields reach the entry unchanged.
 */
const { entry, report } = workerData as { entry: string; report: MessagePort };
const loaded: string[] = [];
registerHooks({
  load(url, context, nextLoad) {
    loaded.push(url);
    return nextLoad(url, context);
  },
});
await import(entry);
report.postMessage(loaded);
