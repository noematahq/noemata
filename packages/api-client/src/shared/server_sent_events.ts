/**
 * The format of the API's server-sent event streams. Each event is unnamed,
 * and its data is one JSON value. The server opens a stream with
 * {@link OPENING_COMMENT} and writes each event with
 * {@link formatServerSentEvent}, and the API client reads a stream with
 * {@link readServerSentEvents}.
 */

/**
 * The first frame of an event stream. Node sends a response's headers with its
 * first write, so without this comment they wait for the first event, and the
 * client's timeout for the headers can expire first.
 */
export const OPENING_COMMENT = ': connected\n\n';

/** The frame of one event whose data is `event` as JSON. */
export function formatServerSentEvent<T>(event: T): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * Yields the JSON value of each event of `body` as it arrives. Comment lines,
 * such as heartbeats, and the other fields of an event are skipped, and so is
 * an event whose data is not JSON. Lines may end in LF or CRLF. The iteration
 * ends when the body ends, and ending it early cancels the body.
 */
export async function* readServerSentEvents<T>(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<T, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // The pieces of the line that the chunks read so far have not ended. Each
  // chunk is searched once, so an event that spans many chunks is read in
  // linear time.
  let pieces: string[] = [];
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      const text = decoder.decode(value, { stream: true });
      let start = 0;
      for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
        pieces.push(text.slice(start, end));
        start = end + 1;
        const joined = pieces.join('');
        const line = joined.endsWith('\r') ? joined.slice(0, -1) : joined;
        pieces = [];
        if (line.startsWith('data:')) {
          const field = line.slice('data:'.length);
          data.push(field.startsWith(' ') ? field.slice(1) : field);
        } else if (line === '' && data.length > 0) {
          // A blank line ends an event.
          const event = parseJSON(data.join('\n'));
          data = [];
          if (event !== null) {
            yield event.value as T;
          }
        }
      }
      if (start < text.length) {
        pieces.push(text.slice(start));
      }
    }
  } finally {
    // A body that failed, for example because its request was aborted, rejects the cancel.
    await reader.cancel().catch(() => {});
  }
}

/** The value of `text` as JSON, or `null` when `text` is not JSON. */
function parseJSON(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}
