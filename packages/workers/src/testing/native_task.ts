import { serveNativeWorker } from '../native_worker_protocol.ts';
import { nativeTaskControls, nativeTaskHandlers } from './native_task_handlers.ts';

serveNativeWorker({ tasks: nativeTaskHandlers, controls: nativeTaskControls });
