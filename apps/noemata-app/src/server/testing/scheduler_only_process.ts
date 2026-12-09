import { startProcessComponents } from '../process_components.ts';

// The child scheduler uses an unreferenced timer, like `WorkflowScheduler`.
const lifetime = new AbortController();
const components = await startProcessComponents({
  signal: lifetime.signal,
  apiEnabled: false,
  schedulerEnabled: process.argv[2] !== 'no-scheduler',
  startAPI: async () => {
    throw new Error('The API is disabled');
  },
  startScheduler: async () => {
    const timer = setInterval(() => {}, 1_000);
    timer.unref();
    return {
      dispose: async () => {
        clearInterval(timer);
      },
    };
  },
});
process.on('message', () => {
  lifetime.abort();
  // The parent asks for an immediate stop, so nothing is drained.
  void components.dispose(AbortSignal.abort());
});
// The IPC channel must not keep the child process alive.
process.channel?.unref();
process.send?.('ready');
