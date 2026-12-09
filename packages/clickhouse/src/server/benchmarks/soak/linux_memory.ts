import { readFile } from 'node:fs/promises';

/** Linux kernel memory counters; smaps values use bytes, cgroup files retain their native units. */
export function parseSmaps(text: string): Record<string, number> {
  return Object.fromEntries(
    [...text.matchAll(/^([A-Za-z_]+):\s+(\d+) kB$/gm)].map(([, key, value]) => [
      key!,
      Number(value) * 1024,
    ]),
  );
}

/** Process accounting and container-wide charges are separate, overlapping measurements. */
export async function linuxMemory() {
  const [smaps, status, cgroup, current, peak, stat, events] = await Promise.all([
    readFile('/proc/self/smaps_rollup', 'utf8'),
    readFile('/proc/self/status', 'utf8'),
    readFile('/proc/self/cgroup', 'utf8'),
    readFile('/sys/fs/cgroup/memory.current', 'utf8'),
    readFile('/sys/fs/cgroup/memory.peak', 'utf8'),
    readFile('/sys/fs/cgroup/memory.stat', 'utf8'),
    readFile('/sys/fs/cgroup/memory.events', 'utf8'),
  ]);
  const counters = (text: string) =>
    Object.fromEntries(
      text
        .trim()
        .split('\n')
        .map((line) => {
          const [key, value] = line.split(' ');
          return [key!, Number(value)];
        }),
    );
  return {
    smaps: parseSmaps(smaps),
    status: parseSmaps(status),
    cgroup: {
      path: cgroup.trim(),
      current: Number(current),
      peak: Number(peak),
      stat: counters(stat),
      events: counters(events),
    },
  };
}
