import { isWatchable, type FileLayer, type WatchableFileLayer } from './file_layer.ts';

/**
 * Returns `layer` without its writes, so a working directory routes a
 * mutation past it to the next layer that accepts the path.
 */
export function readOnly(layer: FileLayer): FileLayer {
  return {
    id: layer.id,
    serves: layer.serves,
    list: (scope, known, signal) => layer.list(scope, known, signal),
    read: (entries, signal) => layer.read(entries, signal),
    ...(isWatchable(layer)
      ? { watch: (listener: Parameters<WatchableFileLayer['watch']>[0]) => layer.watch(listener) }
      : {}),
  };
}
