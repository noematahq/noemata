import { threadId } from 'node:worker_threads';
import { serveNativeWorker } from '../native_worker_protocol.ts';
import { nativeTaskControls, nativeTaskHandlers } from './native_task_handlers.ts';

serveNativeWorker((resources) => {
  if (resources === 'reject') {
    throw new Error('resources rejected');
  }
  return {
    tasks: {
      ...nativeTaskHandlers,
      /** Returns the thread's resource data. */
      resources: () => ({ value: { resources, threadId }, transferList: [] }),
    },
    controls: nativeTaskControls,
  };
});
