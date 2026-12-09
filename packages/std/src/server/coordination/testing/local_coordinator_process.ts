import { once } from 'node:events';
import { LocalCoordinator } from '../local_coordinator.ts';
import { withLocalCoordinationDB } from '../local_coordination_db.ts';

const [directory, mode, expectedHash] = process.argv.slice(2);
if (directory === undefined || mode === undefined) {
  throw new Error('Expected a coordination directory and operation');
}
const started = once(process, 'message');
process.send!('ready');
await started;
if (mode === 'swap') {
  const landed = await new LocalCoordinator({ directory }).compareAndSwap(
    [
      {
        key: '.shared/deployment/head.json',
        expectedHash: expectedHash ?? null,
        value: String(process.pid),
      },
    ],
    null,
  );
  process.send!(landed.size === 1);
} else if (mode === 'claim') {
  const outcome = await new LocalCoordinator({ directory }).claim(
    'occurrence',
    String(process.pid),
    { ttlMs: 60000, signal: null },
  );
  process.send!(outcome);
} else if (mode === 'lease') {
  const disconnected = once(process, 'disconnect');
  const outcome = await new LocalCoordinator({ directory }).lease('resources/demo', 'crashed', {
    ttlMs: 60000,
    signal: null,
  });
  process.send!(outcome);
  await disconnected;
} else if (mode === 'hold') {
  await withLocalCoordinationDB(directory, null, async () => {
    const disconnected = once(process, 'disconnect');
    process.send!('locked');
    await disconnected;
  });
}
if (process.connected) {
  process.disconnect();
}
