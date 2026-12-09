import { formatServerSentEvent } from '@noemata/api-client/server_sent_events.ts';

/** Creates a `text/event-stream` response containing `events` for a stubbed `fetch`. */
export function eventStreamResponse(events: readonly unknown[]): Response {
  return new Response(events.map(formatServerSentEvent).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}
