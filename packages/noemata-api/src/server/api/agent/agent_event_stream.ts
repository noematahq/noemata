import type { Readable } from 'node:stream';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { createJSONEventStream } from '../json_event_stream.ts';

export interface AgentEventStreamOptions {
  /** Signal that ends the stream when the client disconnects or the server closes. */
  signal: AbortSignal;
  /** Runs the event producer. Resolving the promise ends the stream. */
  run(write: (event: AgentEvent) => void): Promise<void>;
  logger: Logger;
}

/** Streams agent events as server-sent events and emits an error event on failure. */
export function createAgentEventStream(options: AgentEventStreamOptions): Readable {
  const { signal, run, logger } = options;
  return createJSONEventStream<AgentEvent>({
    signal,
    run,
    failed: (error) => {
      logger.error('Agent event stream failed', { error });
      return { error: { message: error instanceof Error ? error.message : String(error) } };
    },
  });
}
