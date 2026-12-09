import { describe, expect, it } from 'vitest';
import { formatServerSentEvent, readServerSentEvents } from './server_sent_events.ts';

/** A body that delivers `chunks` one by one, as a network read might split them. */
function body(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  });
}

async function read(chunks: string[]): Promise<unknown[]> {
  const events: unknown[] = [];
  for await (const event of readServerSentEvents(body(chunks))) {
    events.push(event);
  }
  return events;
}

describe('readServerSentEvents', () => {
  it('reads the events formatServerSentEvent writes, skipping comments and other fields', async () => {
    const stream = [
      ': connected\n\n',
      formatServerSentEvent({ changed: {} }),
      ': ping\n\n',
      `event: ignored\n${formatServerSentEvent({ ready: { head: 'r1' } })}`,
    ].join('');

    expect(await read([stream])).toEqual([{ changed: {} }, { ready: { head: 'r1' } }]);
  });

  it('reads events split across chunks, with CRLF line ends and data on several lines', async () => {
    // The two data lines of the first event join with a newline: `{"text":\n"multi"}`.
    const chunks = ['da', 'ta: {"text":', '\r\n', 'data: "multi"}\r\n\r', '\n', 'data: 2\n\n'];

    expect(await read(chunks)).toEqual([{ text: 'multi' }, 2]);
  });

  it('skips an event whose data is not JSON and reads the events after it', async () => {
    const stream = ['data: {"a":\n\n', formatServerSentEvent({ b: 1 })].join('');

    expect(await read([stream])).toEqual([{ b: 1 }]);
  });

  it('reads an event that arrives one character per chunk', async () => {
    const frame = formatServerSentEvent({ text: 'x'.repeat(1_000) });

    expect(await read([...frame])).toEqual([{ text: 'x'.repeat(1_000) }]);
  });
});
