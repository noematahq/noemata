import { withAbort } from '@noemata/std/abort.ts';
import { CDPError } from './screenshot_errors.ts';

/** A message from Chrome: the response to a command, which has an `id`, or an event, which has a `method`. */
interface CDPMessage {
  id?: number;
  result?: unknown;
  error?: { message: string };
  method?: string;
  params?: unknown;
}

interface PendingCommand {
  /** Carried so a failure names the command, not its correlation id. */
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

/**
 * The page target Chrome exposes on its debugging port, as `/json/list`
 * reports it.
 */
interface TargetDescription {
  type: string;
  webSocketDebuggerUrl?: string;
}

/** The browser target Chrome exposes through `/json/version`. */
interface BrowserDescription {
  webSocketDebuggerUrl?: string;
}

/**
 * A single CDP connection to one page or browser target — the whole browser
 * client this CLI needs, in place of a driver library.
 *
 * Only the commands the capture issues are modelled. The capture polls the
 * page for its own progress rather than subscribing to lifecycle events, so
 * this correlates responses to requests, and delivers the one kind of event a
 * caller registers with {@link on}.
 */
export class CDPSession {
  private readonly socket: WebSocket;
  private readonly pending = new Map<number, PendingCommand>();
  private readonly listeners = new Map<string, (params: unknown) => void>();
  private nextId = 1;
  private closure: Error | null = null;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', (event: MessageEvent) => {
      this.receive(event.data as string);
    });
    // A dropped socket must fail every command still waiting on it, or the
    // capture hangs until its own timeout on a browser that has already gone.
    socket.addEventListener('close', () => {
      this.fail(new Error('The browser closed the debugging connection.'));
    });
    socket.addEventListener('error', () => {
      this.fail(new Error('The debugging connection errored.'));
    });
  }

  /**
   * Open a session against the page target on `port`.
   *
   * Chrome publishes its targets over HTTP on the debugging port, so the
   * WebSocket URL is discovered rather than constructed.
   */
  static async connect(port: number, signal: AbortSignal): Promise<CDPSession> {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal });
    if (!response.ok) {
      throw new CDPError('json/list', `HTTP ${response.status} from the debugging port.`);
    }
    const targets = (await response.json()) as TargetDescription[];
    const url = targets.find((target) => target.type === 'page')?.webSocketDebuggerUrl;
    if (url === undefined) {
      throw new CDPError('json/list', 'Chrome exposed no page target to attach to.');
    }

    return CDPSession.connectUrl(url, signal);
  }

  /** Open a session against Chrome's browser target. */
  static async connectBrowser(port: number, signal: AbortSignal): Promise<CDPSession> {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal });
    if (!response.ok) {
      throw new CDPError('json/version', `HTTP ${response.status} from the debugging port.`);
    }
    const { webSocketDebuggerUrl: url } = (await response.json()) as BrowserDescription;
    if (url === undefined) {
      throw new CDPError('json/version', 'Chrome exposed no browser target to attach to.');
    }

    return CDPSession.connectUrl(url, signal);
  }

  private static async connectUrl(url: string, signal: AbortSignal): Promise<CDPSession> {
    const socket = new WebSocket(url);
    try {
      await withAbort(
        new Promise<void>((resolve, reject) => {
          socket.addEventListener('open', () => resolve(), { once: true });
          socket.addEventListener(
            'error',
            () => reject(new CDPError('connect', `Could not open a debugging socket at ${url}.`)),
            { once: true },
          );
        }),
        signal,
      );
    } catch (error) {
      // An abort here would otherwise leave an open socket with no owner,
      // holding the event loop past the point the CLI meant to exit.
      socket.close();
      throw error;
    }
    return new CDPSession(socket);
  }

  /** Issue a CDP command and resolve with its result. */
  async send<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<T> {
    if (this.closure) {
      throw new CDPError(method, this.closure.message, { cause: this.closure });
    }
    const id = this.nextId++;
    const result = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
    });
    try {
      // Throws when the socket is already CLOSING/CLOSED — Chrome died. The
      // entry has to come back out before that propagates, or `fail()` later
      // rejects a promise nothing is awaiting, which Node treats as fatal.
      this.socket.send(JSON.stringify({ id, method, params }));
    } catch (error) {
      this.pending.delete(id);
      result.catch(() => {});
      throw new CDPError(method, 'The debugging connection is no longer open.', { cause: error });
    }
    try {
      return (await withAbort(result, signal)) as T;
    } finally {
      // An abort settles the caller without settling this entry; drop it so the
      // map stays a faithful record of what is actually in flight.
      this.pending.delete(id);
    }
  }

  /**
   * Calls `listener` with the parameters of each `method` event, in place of
   * an earlier listener for the same event. Chrome sends the events of a
   * domain only after the domain's `enable` command.
   */
  on(method: string, listener: (params: unknown) => void): void {
    this.listeners.set(method, listener);
  }

  close(): void {
    this.fail(new Error('The debugging connection was closed.'));
    this.socket.close();
  }

  private receive(raw: string): void {
    const message = JSON.parse(raw) as CDPMessage;
    // Events carry no `id`.
    if (message.id === undefined) {
      if (message.method !== undefined) {
        this.listeners.get(message.method)?.(message.params);
      }
      return;
    }
    const command = this.pending.get(message.id);
    if (!command) {
      return;
    }
    this.pending.delete(message.id);
    if (message.error) {
      command.reject(new CDPError(command.method, message.error.message));
      return;
    }
    command.resolve(message.result);
  }

  /** Reject everything in flight and refuse further commands. */
  private fail(error: Error): void {
    if (this.closure) {
      return;
    }
    this.closure = error;
    for (const command of this.pending.values()) {
      command.reject(error);
    }
    this.pending.clear();
  }
}
