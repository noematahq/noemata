/** The connection an HTTP/1.1 request arrived on. */
interface RawConnection {
  once(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
}

/**
 * The member of an HTTP/1.1 `IncomingMessage` or an HTTP/2 `Http2ServerRequest`
 * that {@link clientDisconnectSignal} reads.
 */
interface RawRequest {
  readonly socket: RawConnection;
}

/**
 * The members of an HTTP/1.1 `ServerResponse` or an HTTP/2 `Http2ServerResponse`
 * that {@link clientDisconnectSignal} reads.
 */
interface RawResponse {
  readonly writableEnded: boolean;
  /** `null` while an HTTP/1.1 response waits behind the responses to earlier pipelined requests. */
  readonly socket: unknown;
  once(event: 'close', listener: () => void): unknown;
}

/**
 * Returns a signal that aborts when the client disconnects before `response`
 * has ended. Create the signal in an `onRequest` hook. A response emits
 * `close` only once, and a signal created after a disconnect never aborts.
 *
 * Both protocols emit `close` on the response for a disconnect and after a
 * completed response. `writableEnded` is `false` only after a disconnect.
 * `writableFinished` does not distinguish the two over HTTP/2, because Node
 * emits `finish` right before `close` when the client resets the stream. The
 * request's own `close` does not work over HTTP/1.1: Node emits it once the
 * request body has been read, whether or not the client is still connected.
 *
 * An HTTP/1.1 response that waits behind a pipelined request has no socket
 * yet, and it emits no `close` when the connection closes before its turn.
 * The connection's own `close` aborts the signal of such a response.
 */
export function clientDisconnectSignal(request: RawRequest, response: RawResponse): AbortSignal {
  const controller = new AbortController();
  const abort = (): void => {
    if (!response.writableEnded) {
      controller.abort();
    }
  };
  response.once('close', abort);
  if (response.socket === null) {
    const connection = request.socket;
    connection.once('close', abort);
    response.once('close', () => connection.off('close', abort));
  }
  return controller.signal;
}
